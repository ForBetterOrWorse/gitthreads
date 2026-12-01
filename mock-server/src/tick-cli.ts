import process from 'node:process';
import { parseCommand, sendCommand, USAGE } from './control-client';

async function main(): Promise<number> {
  const command = parseCommand(process.argv.slice(2));
  if (!command) {
    console.error(USAGE);
    return 2;
  }
  const result = await sendCommand(command);
  if (!result.ok) {
    console.error(result.message);
    return 1;
  }
  console.log(result.text);
  return 0;
}

process.exitCode = await main();
