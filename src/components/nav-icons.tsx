import { BookmarkIcon, CodeReviewIcon, EyeIcon, FlameIcon, GitPullRequestIcon, IssueOpenedIcon, MentionIcon, OrganizationIcon, PeopleIcon, PersonIcon, ShieldIcon } from '@primer/octicons-react';
import { Avatar } from '@primer/react';
import { useState, type ReactNode } from 'react';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';

/** The icons of the inbox sidebar's rows. The settings pages show the same ones, so a row reads the same in both places. */
export const ATTENTION_ICONS: Record<AttentionCategory, ReactNode> = {
  mention: <MentionIcon />,
  'team-mention': <PeopleIcon />,
  'review-requested': <EyeIcon />,
  'team-review-requested': <PeopleIcon />,
  assign: <PersonIcon />,
  'approval-requested': <CodeReviewIcon />,
  'security-alert': <ShieldIcon />,
};

export const PRIORITY_ICONS = {
  bookmarked: <BookmarkIcon />,
  'need-attention': <FlameIcon />,
  'your-prs': <GitPullRequestIcon />,
  'your-issues': <IssueOpenedIcon />,
} as const;

/** The owner's logo, or a generic icon while there is no URL or when the image fails to load. */
export function OwnerLogo({ avatarUrl, square }: { avatarUrl: string; square: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (avatarUrl === '' || failedUrl === avatarUrl) {
    return square ? <OrganizationIcon /> : <PersonIcon />;
  }
  return <Avatar src={avatarUrl} size={16} square={square} alt="" onError={() => setFailedUrl(avatarUrl)} />;
}
