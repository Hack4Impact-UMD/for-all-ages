import styles from "../Registration.module.css";

export default function DateInput({
  name,
  required,
  className,
  min,
  max,
  defaultValue,
}: {
  name: string;
  required: boolean;
  className?: string;
  min?: string;
  max?: string;
  defaultValue?: string;
}) {
  return (
    <input
      type="date"
      name={name}
      min={min}
      max={max}
      defaultValue={defaultValue}
      required={required}
      className={className ?? styles.fieldInput}
      style={{ maxWidth: 250 }}
    />
  );
}
