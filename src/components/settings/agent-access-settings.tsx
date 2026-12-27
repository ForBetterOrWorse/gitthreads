import { useEffect, useState } from 'react';
import { getAgentAdvisoryAccess, setAgentAdvisoryAccess } from '../../ipc/commands';
import { SettingBox } from './setting-box';
import { SettingSwitchRow } from './setting-switch-row';

export function AgentAccessSettings() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    getAgentAdvisoryAccess()
      .then(setAllowed)
      .catch(() => undefined);
  }, []);

  // The switch moves only after the save, so it never claims advisories are hidden while agents can still read them.
  async function change(next: boolean) {
    setFailed(false);
    try {
      await setAgentAdvisoryAccess(next);
      setAllowed(next);
    } catch {
      setFailed(true);
    }
  }

  if (allowed === null) {
    return null;
  }

  return (
    <SettingBox>
      <SettingSwitchRow
        label="Let AI agents read security advisories"
        description="When this is on, agents you connect to GitThreads can read the titles of security advisories, and the pull requests that fix them in private forks. These can describe vulnerabilities that aren't fixed yet, and what an agent reads goes to its model provider."
        strong
        checked={allowed}
        failed={failed}
        onChange={(next) => void change(next)}
      />
    </SettingBox>
  );
}
