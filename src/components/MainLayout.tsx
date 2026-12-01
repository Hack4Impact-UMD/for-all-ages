import Navbar from "./Navbar";
import { Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import AdminContact from "./AdminContact";

export default function MainLayout() {
  const { user, participant, isAdmin, loading, participantLoading } = useAuth();
  // Participants, plus sub-admins who opted in to participate. isAdmin is
  // true for sub-admins too.
  const showAdminContact =
    !loading &&
    !participantLoading &&
    Boolean(user) &&
    (!isAdmin || participant?.participantOptIn === true);

  return (
    <div>
      <div style={{
        position: "fixed",
        top: 0,
        left: 0,
        width: "100vw",
        zIndex: 1000,
      }}>
        <Navbar />
      </div>
      {/* Bottom padding keeps the floating button from covering the end of the page. */}
      <div style={{ paddingTop: "80px", paddingBottom: showAdminContact ? "96px" : undefined }}>
        <Outlet />
      </div>
      {showAdminContact && <AdminContact userEmail={user?.email} />}
    </div>
  )
}
