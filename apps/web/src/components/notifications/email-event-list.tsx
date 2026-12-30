"use client";

import { CheckboxList } from "./checkbox-list";
import { type EmailEvent, emailEvents } from "./common";

const LABELS: Record<EmailEvent, string> = {
  opened: "New issues and pull requests",
  commented: "Comments",
  reviewed: "Reviews and replies to them",
  assigned: "Assignments and review requests to others",
  closed: "Closing, reopening and merging",
  released: "Releases",
};

export function EmailEventList(props: {
  value: readonly EmailEvent[];
  disabled?: boolean;
  onChange: (value: EmailEvent[]) => void;
}) {
  return (
    <CheckboxList
      {...props}
      legend="Email me about"
      options={emailEvents.map((value) => ({ value, label: LABELS[value] }))}
    />
  );
}
