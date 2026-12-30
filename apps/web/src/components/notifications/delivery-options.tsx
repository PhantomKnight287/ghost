import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";

/** Where activity someone follows reaches them, for the menus of a watched repository and a subscribed thread. */
export function DeliveryOptions({
  email,
  onEmailChange,
}: {
  email: boolean;
  onEmailChange: (email: boolean) => void;
}) {
  return (
    <DropdownMenuRadioGroup
      value={email ? "email" : "inbox"}
      onValueChange={(next) => onEmailChange(next === "email")}
    >
      <DropdownMenuLabel>Notify me in</DropdownMenuLabel>
      <DropdownMenuRadioItem value="inbox">Inbox</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="email">
        Inbox and email
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
}
