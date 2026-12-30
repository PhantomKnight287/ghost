import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";

/** Where activity someone follows reaches them, for the menus of a watched repository and a subscribed thread. */
export function DeliveryOptions({
  email,
  emailDefault,
  onEmailChange,
}: {
  /** Null follows `emailDefault`. */
  email: boolean | null;
  emailDefault: boolean;
  onEmailChange: (email: boolean | null) => void;
}) {
  return (
    <DropdownMenuRadioGroup
      value={String(email)}
      onValueChange={(next) =>
        onEmailChange(next === "null" ? null : next === "true")
      }
    >
      <DropdownMenuLabel>Notify me in</DropdownMenuLabel>
      <DropdownMenuRadioItem value="null">
        My default ({emailDefault ? "inbox and email" : "inbox"})
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="false">Inbox</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="true">
        Inbox and email
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
}
