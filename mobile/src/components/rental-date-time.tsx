import { Text, View } from "react-native";
import { DateField } from "./date-field";
import { TimeField } from "./time-field";
import { useTheme } from "@/theme";
export function RentalDateTime({
  label,
  combinedLabel,
  allowClear = false,
  value,
  onChange,
  disabled,
  error,
}: {
  label: string;
  combinedLabel?: string;
  allowClear?: boolean;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  const theme = useTheme();
  const [date = "", time = ""] = value.split("T");
  return (
    <View style={{ gap: combinedLabel ? 6 : 14 }}>
      {combinedLabel && <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "600" }}>{combinedLabel}</Text>}
      <View style={combinedLabel ? { flexDirection: "row", gap: 8 } : { gap: 14 }}>
        <View style={combinedLabel ? { flex: 3, minWidth: 0 } : undefined}>
          <DateField
            label={`Ngày ${label}`}
            value={date}
            onChange={(day) => onChange(day ? `${day}T${time || "08:00"}` : "")}
            disabled={disabled}
            hideLabel={!!combinedLabel}
            showClear={combinedLabel ? allowClear : undefined}
          />
        </View>
        <View style={combinedLabel ? { flex: 2, minWidth: 0 } : undefined}>
          <TimeField
            label={`Giờ ${label}`}
            value={time}
            onChange={(clock) => onChange(date ? `${date}T${clock}` : "")}
            disabled={disabled || !date}
            hideLabel={!!combinedLabel}
          />
        </View>
      </View>
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={{ color: theme.danger, fontSize: 13 }}
        >
          {error}
        </Text>
      )}
    </View>
  );
}
