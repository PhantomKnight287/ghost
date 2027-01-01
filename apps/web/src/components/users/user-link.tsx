import { botAppSlug } from "@ghost/permissions";

import { Link } from "@/components/link";
import { BotBadge } from "@/components/users/bot-badge";
import { ProfileAvatar } from "@/components/users/profile-avatar";
import { cn } from "@/lib/utils";

/** An account as shown: by its display name, else its username, and a bot with a badge, else by its app's slug. Display names are not unique, so whatever wraps this says the username. */
export function UserName({
  username,
  name,
}: {
  username: string;
  name?: string | null;
}) {
  const app = botAppSlug(username);
  return (
    <>
      {name?.trim() || (app ?? username)}
      {app && <BotBadge />}
    </>
  );
}

/** An account linking to its profile, its username on hover, with the avatar in front when `avatar` sets its size. A bot links to its app's page and wears a badge. A deleted account has no username and no profile to link to. `via` names the app a user-to-server token acted through, as GitHub's "via" does. */
export function UserLink({
  username,
  name,
  image,
  avatar,
  className,
  via,
}: {
  username: string;
  name?: string | null;
  image?: string | null;
  avatar?: "sm" | "xs";
  className?: string;
  via?: { slug: string; name: string } | null;
}) {
  if (via)
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        <UserLink
          username={username}
          name={name}
          image={image}
          avatar={avatar}
          className={className}
        />
        <span className="text-muted-foreground">via</span>
        <Link
          href={`/apps/${via.slug}`}
          className="font-medium text-foreground hover:underline"
        >
          {via.name}
        </Link>
      </span>
    );

  if (!username) {
    return <span className={cn("font-medium", className)}>Someone</span>;
  }

  const app = botAppSlug(username);

  return (
    <Link
      href={app ? `/apps/${app}` : `/${username}`}
      title={`@${app ?? username}`}
      className={cn(
        "inline-flex items-center gap-1.5 font-medium text-foreground hover:underline",
        className,
      )}
    >
      {avatar && (
        <ProfileAvatar
          name={name?.trim() || username}
          image={image}
          className={avatar === "xs" ? "size-4" : "size-6"}
          fallbackClassName="text-[10px]"
        />
      )}
      <UserName username={username} name={name} />
    </Link>
  );
}
