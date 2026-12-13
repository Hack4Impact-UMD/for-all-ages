/**
 * Service for retrieving participant data from Pinecone
 */
import { getFirestore } from 'firebase-admin/firestore';
import { getPineconeClient, getIndexName } from '../config/pinecone.config.js';
import { logger } from '../utils/logger.js';
import { isValidEmbedding } from '../utils/similarity.js';
import type { ParticipantWithEmbedding } from '../types/matching.types.js';

// 100 records of 1024 floats is well under Pinecone's 4MB response limit.
const FETCH_BATCH_SIZE = 100;
// listPaginated returns at most 100 ids per page.
const LIST_PAGE_SIZE = 100;

type PineconeIndex = ReturnType<Awaited<ReturnType<typeof getPineconeClient>>['index']>;

/**
 * List every vector id in the default namespace, following pagination tokens.
 */
async function listAllIds(index: PineconeIndex): Promise<string[]> {
  const ids: string[] = [];
  let paginationToken: string | undefined;
  do {
    const page = await index.listPaginated({ limit: LIST_PAGE_SIZE, paginationToken });
    for (const vector of page.vectors ?? []) {
      if (vector.id) {
        ids.push(vector.id);
      }
    }
    paginationToken = page.pagination?.next;
  } while (paginationToken);
  return ids;
}

function normalizeStoredUserType(userType: unknown): 'Student' | 'Adult' | 'unknown' {
  if (typeof userType !== 'string') {
    return 'unknown';
  }

  const normalized = userType.trim().toLowerCase();
  if (normalized === 'student') {
    return 'Student';
  }
  if (normalized === 'adult') {
    return 'Adult';
  }
  return 'unknown';
}

/**
 * Fetch waitlisted participant IDs from Firebase
 * 
 * @returns Set of waitlisted participant IDs
 */
async function getWaitlistedIds(): Promise<Set<string>> {
  try {
    const db = getFirestore();
    const waitlistSnap = await db.collection('waitlist').get();
    const waitlistedIds = new Set<string>();
    
    waitlistSnap.forEach((doc) => {
      waitlistedIds.add(doc.id);
    });
    
    logger.info(`Fetched ${waitlistedIds.size} waitlisted participant IDs from Firebase`);
    return waitlistedIds;
  } catch (error) {
    logger.error('Error fetching waitlisted IDs:', error);
    // Waitlisted users have vectors too, so matching without this list would
    // pair them. Fail the run instead.
    throw new Error(`Could not load the waitlist; matching aborted: ${error}`);
  }
}

/**
 * Fetch all participants from Pinecone index
 * 
 * @returns Object with students and seniors arrays
 */
export async function fetchAllParticipants(): Promise<{
  students: ParticipantWithEmbedding[];
  seniors: ParticipantWithEmbedding[];
  excluded: Array<{ id: string; reason: string }>;
}> {
  logger.info('Fetching all participants from Pinecone...');
  
  const client = await getPineconeClient();
  const indexName = getIndexName();
  const index = client.index(indexName);
  
  try {
    // Get index statistics to determine total vectors
    const stats = await index.describeIndexStats();
    const totalVectors = stats.totalRecordCount || 0;
    
    logger.info(`Total vectors in index: ${totalVectors}`);
    
    if (totalVectors === 0) {
      logger.warn('No vectors found in index');
      return { students: [], seniors: [], excluded: [] };
    }
    
    const allParticipants: ParticipantWithEmbedding[] = [];
    const excluded: Array<{ id: string; reason: string }> = [];
    
    // Enumerate ids page by page, then fetch the records in small batches.
    // A single query with includeValues for the whole index fails once the
    // response passes Pinecone's 4MB limit (about 400 records of 1024 floats).
    // listPaginated works on serverless indexes only.
    const ids = await listAllIds(index);
    logger.info(`Listed ${ids.length} vector ids`);
    
    // Fetch waitlisted IDs to exclude from matching
    const waitlistedIds = await getWaitlistedIds();
    
    const idsToFetch: string[] = [];
    for (const id of ids) {
      // Skip waitlisted participants
      if (waitlistedIds.has(id)) {
        logger.info(`Skipping waitlisted participant ${id}`);
        excluded.push({
          id,
          reason: 'Participant is on the waitlist',
        });
        continue;
      }
      idsToFetch.push(id);
    }
    
    for (let i = 0; i < idsToFetch.length; i += FETCH_BATCH_SIZE) {
      const batchIds = idsToFetch.slice(i, i + FETCH_BATCH_SIZE);
      const fetchResult = await index.fetch(batchIds);
      
      for (const [id, record] of Object.entries(fetchResult.records)) {
        try {
          const participant = parseParticipantFromRecord(id, record);
          
          // Validate embedding
          if (!isValidEmbedding(participant.embedding)) {
            logger.warn(`Invalid embedding for participant ${participant.id}`);
            excluded.push({
              id: participant.id,
              reason: 'Invalid or zero embedding vector',
            });
            continue;
          }
          
          allParticipants.push(participant);
        } catch (error) {
          logger.error(`Error parsing participant ${id}:`, error);
          excluded.push({
            id,
            reason: error instanceof Error ? error.message : 'Parse error',
          });
        }
      }
    }
    
    logger.info(`Retrieved ${allParticipants.length} participants in batches of ${FETCH_BATCH_SIZE}`);
    
    // Separate into students and seniors
    const students = allParticipants.filter(p => 
      p.user_type === 'Student'
    );
    const seniors = allParticipants.filter(p => 
      p.user_type === 'Adult'
    );
    
    logger.info(`Separated participants: ${students.length} students, ${seniors.length} seniors`);
    
    if (excluded.length > 0) {
      logger.warn(`Excluded ${excluded.length} participants due to validation errors`);
    }
    
    // Validate data completeness
    validateParticipantData(students, seniors);
    
    return { students, seniors, excluded };
    
  } catch (error) {
    logger.error('Error fetching participants from Pinecone:', error);
    throw error;
  }
}

/**
 * Fetch specific participants by IDs
 * 
 * @param ids Array of participant IDs to fetch
 * @returns Array of participants
 */
export async function fetchParticipantsByIds(
  ids: string[]
): Promise<ParticipantWithEmbedding[]> {
  logger.info(`Fetching ${ids.length} specific participants...`);
  
  const client = await getPineconeClient();
  const indexName = getIndexName();
  const index = client.index(indexName);
  
  try {
    const participants: ParticipantWithEmbedding[] = [];
    
    // Fetch in small batches so each response stays under Pinecone's 4MB limit
    for (let i = 0; i < ids.length; i += FETCH_BATCH_SIZE) {
      const batchIds = ids.slice(i, i + FETCH_BATCH_SIZE);
      
      const fetchResult = await index.fetch(batchIds);
      
      for (const [id, record] of Object.entries(fetchResult.records)) {
        try {
          const participant = parseParticipantFromRecord(id, record);
          participants.push(participant);
        } catch (error) {
          logger.error(`Error parsing participant ${id}:`, error);
        }
      }
    }
    
    logger.info(`Successfully fetched ${participants.length} participants`);
    return participants;
    
  } catch (error) {
    logger.error('Error fetching participants by IDs:', error);
    throw error;
  }
}

/**
 * Helper to extract dynamic numeric answers from metadata
 */
function extractNumericAnswers(metadata: Record<string, any>): Record<string, number> {
  const numericAnswers: Record<string, number> = {};
  for (const [key, value] of Object.entries(metadata)) {
    // Collect purely numeric values (avoiding reserved keys)
    if (typeof value === 'number' && key !== 'full_text_length') {
      numericAnswers[key] = value;
    }
  }
  return numericAnswers;
}

/**
 * Parse participant data from Pinecone fetch record
 */
function parseParticipantFromRecord(id: string, record: any): ParticipantWithEmbedding {
  const metadata = record.metadata || {};
  
  return {
    id: id,
    user_type: normalizeStoredUserType(metadata.user_type),
    embedding: record.values || [],
    pronouns: metadata.pronouns || undefined,
    numericAnswers: extractNumericAnswers(metadata),
    metadata: metadata,
  };
}

/**
 * Validate participant data completeness and consistency
 */
function validateParticipantData(
  students: ParticipantWithEmbedding[],
  seniors: ParticipantWithEmbedding[]
): void {
  // Check for empty arrays
  if (students.length === 0) {
    logger.warn('No students found in dataset');
  }
  
  if (seniors.length === 0) {
    logger.warn('No seniors found in dataset');
  }
  
  // Check for unequal numbers
  if (students.length !== seniors.length) {
    logger.warn(
      `Unequal participant counts: ${students.length} students vs ${seniors.length} seniors`
    );
  }
  
  // Validate embedding dimensions consistency
  const allParticipants = [...students, ...seniors];
  if (allParticipants.length > 0) {
    const firstDimension = allParticipants[0].embedding.length;
    const inconsistentDimensions = allParticipants.some(
      p => p.embedding.length !== firstDimension
    );
    
    if (inconsistentDimensions) {
      logger.error('Inconsistent embedding dimensions detected across participants');
      throw new Error('Embedding dimension mismatch');
    }
  }
  
  // Check for missing Q scores
  const missingQScores = allParticipants.filter(
    p => !p.numericAnswers || Object.keys(p.numericAnswers).length === 0
  );
  
  if (missingQScores.length > 0) {
    logger.warn(
      `${missingQScores.length} participants have no parsed numeric answers.`
    );
  }
}
