/** The home page's sections in order: the contents sidebar and drawer link to each by its id. */
export const SECTIONS = [
  { id: "start", label: "Getting started" },
  { id: "github", label: "Using it with GitHub" },
  { id: "tools", label: "Your tools" },
  { id: "review", label: "Code review" },
  { id: "stacks", label: "Stacked pull requests" },
  { id: "issues", label: "Issues" },
  { id: "security", label: "Security" },
  { id: "search", label: "Search" },
  { id: "apps", label: "Apps and webhooks" },
  { id: "moving", label: "Moving in" },
  { id: "agents", label: "For AI agents" },
  { id: "self-hosting", label: "Self-hosting" },
  { id: "haunted", label: "Haunted headers" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];
