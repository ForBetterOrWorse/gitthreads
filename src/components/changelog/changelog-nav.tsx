import { ArrowLeftIcon, MegaphoneIcon, PackageIcon } from '@primer/octicons-react';
import { CounterLabel, Heading, IconButton, Stack, TreeView } from '@primer/react';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { productTree } from '../../changelog/select-posts';
import { useChangelogStore } from '../../store/changelog-store';
import { useViewStore } from '../../store/view-store';
import styles from './changelog-nav.module.css';

type ProductItemProps = {
  id: string;
  label: string;
  unread: number;
  current: boolean;
  icon: ReactNode;
  onSelect: () => void;
};

function ProductItem({ id, label, unread, current, icon, onSelect }: ProductItemProps) {
  return (
    <TreeView.Item
      id={id}
      // The counter is visual only; the item's name carries the count.
      aria-label={unread > 0 ? `${label}, ${unread} unread` : undefined}
      current={current}
      onSelect={onSelect}
    >
      <TreeView.LeadingVisual>{icon}</TreeView.LeadingVisual>
      {label}
      {unread > 0 ? (
        <TreeView.TrailingVisual>
          <CounterLabel>{unread}</CounterLabel>
        </TreeView.TrailingVisual>
      ) : null}
    </TreeView.Item>
  );
}

/** The changelog's left pane: a way back to the inbox and the products to narrow the posts by. */
export function ChangelogNav() {
  const posts = useChangelogStore((state) => state.posts);
  const product = useViewStore((state) => state.changelog.product);
  const tree = useMemo(() => productTree(posts), [posts]);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The inbox that held focus is hidden behind this screen, so focus starts at its heading.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <Stack direction="vertical" gap="condensed">
      <Stack direction="horizontal" align="center" gap="condensed">
        <IconButton icon={ArrowLeftIcon} aria-label="Back to inbox" variant="invisible" onClick={() => useViewStore.getState().closeChangelog()} />
        <Heading as="h1" variant="medium" ref={headingRef} tabIndex={-1} className={styles.heading}>
          GitHub changelog
        </Heading>
      </Stack>
      <TreeView aria-label="Products">
        <ProductItem id="all-updates" label="All updates" unread={tree.total} current={product === null} icon={<MegaphoneIcon />} onSelect={() => useViewStore.getState().setChangelogProduct(null)} />
        {tree.products.map(({ name, unread }) => (
          <ProductItem key={name} id={`product:${name}`} label={name} unread={unread} current={product === name} icon={<PackageIcon />} onSelect={() => useViewStore.getState().setChangelogProduct(name)} />
        ))}
      </TreeView>
    </Stack>
  );
}
