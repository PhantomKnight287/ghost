import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function HourSelect({
  label,
  value,
  except,
  disabled,
  onChange,
}: {
  /** For screen readers. */
  label: string;
  value: number;
  /** An hour not offered. */
  except?: number;
  disabled?: boolean;
  onChange: (hour: number) => void;
}) {
  return (
    <Select
      value={String(value)}
      disabled={disabled}
      onValueChange={(next) => onChange(Number(next))}
    >
      <SelectTrigger aria-label={label} className="w-24">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Array.from({ length: 24 }, (_, hour) => hour)
          .filter((hour) => hour !== except)
          .map((hour) => (
            <SelectItem key={hour} value={String(hour)}>
              {String(hour).padStart(2, "0")}:00
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  );
}
