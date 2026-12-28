import { BookmarkIcon, CheckIcon, ClockIcon, CodeReviewIcon, EyeIcon, FlameIcon, GitPullRequestIcon, HubotIcon, IssueOpenedIcon, MentionIcon, OrganizationIcon, PeopleIcon, PersonIcon, RepoIcon, ShieldIcon } from '@primer/octicons-react';
import { Avatar } from '@primer/react';
import { useState, type ElementType, type ReactNode } from 'react';
import type { OwnerGroupKey } from '../inbox/sidebar-rows';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import { sizedAvatarUrl } from './sized-avatar-url';

/** The icons of Need attention's categories on the settings pages. In the sidebar, nested rows are text only. */
export const ATTENTION_ICONS: Record<AttentionCategory, ReactNode> = {
  mention: <MentionIcon />,
  'team-mention': <PeopleIcon />,
  'review-requested': <EyeIcon />,
  'team-review-requested': <PeopleIcon />,
  assign: <PersonIcon />,
  'approval-requested': <CodeReviewIcon />,
  'security-alert': <ShieldIcon />,
};

/** The icons of the inbox sidebar's rows. The settings pages show the same ones, so a row reads the same in both places. */
export const PRIORITY_ICONS = {
  bookmarked: <BookmarkIcon />,
  reminders: <ClockIcon />,
  done: <CheckIcon />,
  'need-attention': <FlameIcon />,
  'your-prs': <GitPullRequestIcon />,
  'your-issues': <IssueOpenedIcon />,
} as const;

/** The icons of the owner groups, for the sidebar in both forms and the settings pages. */
export const OWNER_GROUP_ICONS: Record<OwnerGroupKey, ElementType> = {
  viewer: RepoIcon,
  organizations: OrganizationIcon,
  people: PeopleIcon,
};

/** The avatar, or the fallback icon while there is no URL or when the image fails to load. */
function AvatarOrIcon({ avatarUrl, square, fallback }: { avatarUrl: string; square: boolean; fallback: ReactNode }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (avatarUrl === '' || failedUrl === avatarUrl) {
    return fallback;
  }
  return <Avatar src={sizedAvatarUrl(avatarUrl)} size={16} square={square} alt="" onError={() => setFailedUrl(avatarUrl)} />;
}

/** The owner's logo: square for an organization, round for a person. */
export function OwnerLogo({ avatarUrl, square }: { avatarUrl: string; square: boolean }) {
  return <AvatarOrIcon avatarUrl={avatarUrl} square={square} fallback={square ? <OrganizationIcon /> : <PersonIcon />} />;
}

/** A bot's avatar, square because Primer draws non-human accounts square. */
export function BotLogo({ avatarUrl }: { avatarUrl: string }) {
  return <AvatarOrIcon avatarUrl={avatarUrl} square fallback={<HubotIcon />} />;
}
