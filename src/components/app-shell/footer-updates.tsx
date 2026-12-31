import { Button, Tooltip } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';
import { useShortcutKey } from '../../hooks/use-shortcut-key';
import { loadHeldItems } from '../../inbox/load-held-items';
import { loadHeldPosts } from '../../news/load-held-posts';
import { useInboxStore } from '../../store/inbox-store';
import { useNewsStore } from '../../store/news-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useViewStore } from '../../store/view-store';
import styles from './footer-updates.module.css';

const MAX_COUNTED = 10;

/** The key in the form `aria-keyshortcuts` takes, which has no `Mod` and can't express a two-key shortcut. */
function ariaKeyShortcuts(key: string): string | undefined {
  return key.includes(' ') ? undefined : key.replace('Mod+', platform() === 'macos' ? 'Meta+' : 'Control+');
}

function Dot() {
  return <span aria-hidden="true" className={styles.dot} />;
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
  const shortcut = useShortcutKey('loadNew');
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
    <Tooltip text={collapsed ? name : ''} type={collapsed ? 'label' : 'description'} keybindingHint={collapsed ? (shortcut ?? undefined) : undefined} direction="e">
      <Button
        variant="invisible"
        size="small"
        leadingVisual={Dot}
        trailingVisual={!collapsed && shortcut !== null ? <KeybindingHint keys={shortcut} /> : undefined}
        aria-label={collapsed ? undefined : name}
        aria-keyshortcuts={collapsed || shortcut === null ? undefined : ariaKeyShortcuts(shortcut)}
        className={collapsed ? `${styles.button} ${styles.compact}` : styles.button}
        onClick={inNews ? loadHeldPosts : loadHeldItems}
      >
        {collapsed ? amount : label}
      </Button>
    </Tooltip>
  );
}
