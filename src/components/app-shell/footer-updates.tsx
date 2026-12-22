import { Button, Tooltip } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { loadHeldItems } from '../../inbox/load-held-items';
import { loadHeldPosts } from '../../news/load-held-posts';
import { useInboxStore } from '../../store/inbox-store';
import { useNewsStore } from '../../store/news-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useViewStore } from '../../store/view-store';
import styles from './footer-updates.module.css';

const MAX_COUNTED = 10;
const SHORTCUT = 'n';

function Dot() {
  return <span aria-hidden="true" className={styles.dot} />;
}

function ShortcutHint() {
  return <KeybindingHint keys={SHORTCUT} />;
}

/**
 * A line above the account row that offers the held changes of the screen in view: new posts on the news screen, new
 * notifications elsewhere. Renders nothing while that screen has nothing held. In the collapsed sidebar, it shows the count
 * alone, with the button's name in a tooltip. The shortcut shows in the button, or in the tooltip while collapsed.
 */
export function FooterUpdates() {
  const inNews = useViewStore((state) => state.screen === 'news');
  const notifications = useInboxStore((state) => state.newItemCount());
  const posts = useNewsStore((state) => state.newPostGuids().length);
  const collapsed = useSidebarCollapseStore((state) => state.collapsed);
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const count = inNews ? posts : notifications;
  if (count === 0) {
    return null;
  }
  const noun = inNews ? 'post' : 'notification';
  const amount = count > MAX_COUNTED ? `${MAX_COUNTED}+` : String(count);
  const label = `${amount} new ${count === 1 ? noun : `${noun}s`}`;
  const name = `Load ${label}`;
  // Always wrapped, with no text or key hint while expanded, so a toggle keeps the button mounted and focused.
  return (
    <Tooltip text={collapsed ? name : ''} type={collapsed ? 'label' : 'description'} keybindingHint={collapsed && singleKeyShortcuts ? SHORTCUT : undefined} direction="e">
      <Button
        variant="invisible"
        size="small"
        leadingVisual={Dot}
        trailingVisual={!collapsed && singleKeyShortcuts ? ShortcutHint : undefined}
        aria-label={collapsed ? undefined : name}
        aria-keyshortcuts={!collapsed && singleKeyShortcuts ? SHORTCUT : undefined}
        className={collapsed ? `${styles.button} ${styles.compact}` : styles.button}
        onClick={inNews ? loadHeldPosts : loadHeldItems}
      >
        {collapsed ? amount : label}
      </Button>
    </Tooltip>
  );
}
