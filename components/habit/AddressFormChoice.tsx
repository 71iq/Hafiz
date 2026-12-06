import { View } from "react-native";
import { Text } from "@/components/ui/Text";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import type { AddressForm } from "@/lib/engagement/address";
import type { UIStrings } from "@/lib/i18n/strings";

export function AddressFormChoice({
  value,
  onChange,
  s,
}: {
  value: AddressForm | null;
  onChange: (form: AddressForm) => void;
  s: UIStrings;
}) {
  return (
    <View style={{ gap: 8 }}>
      <Text dir="rtl" variant="title-sm">
        {s["ob.address"]}
      </Text>
      <ToggleGroup<AddressForm | "">
        dir="rtl"
        accessibilityLabel={s["ob.address"]}
        value={value ?? ""}
        onValueChange={(form) => {
          if (form) onChange(form);
        }}
        items={[
          { value: "m", label: "أنتَ" },
          { value: "f", label: "أنتِ" },
        ]}
      />
    </View>
  );
}
