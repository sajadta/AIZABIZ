import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paperTradeHistory } from '../state';
import { savePostgresDb } from '../services/persistence';

test('savePostgresDb never overwrites live state files while running inside unit tests', async () => {
  const workspacePath = path.join(process.cwd(), '.upstox_algo_state.json');
  const tmpLocalPath = path.join(os.tmpdir(), 'upstox_algo_local_db.json');

  const beforeWorkspace = fs.existsSync(workspacePath) ? fs.readFileSync(workspacePath, 'utf-8') : null;
  const beforeTmpLocal = fs.existsSync(tmpLocalPath) ? fs.readFileSync(tmpLocalPath, 'utf-8') : null;

  const prevHist = [...paperTradeHistory];
  paperTradeHistory.length = 0;
  paperTradeHistory.push({ id: 'TEST_ONLY_DO_NOT_SAVE', symbol: 'TEST 100 CE' });

  await savePostgresDb();

  paperTradeHistory.length = 0;
  paperTradeHistory.push(...prevHist);

  const afterWorkspace = fs.existsSync(workspacePath) ? fs.readFileSync(workspacePath, 'utf-8') : null;
  const afterTmpLocal = fs.existsSync(tmpLocalPath) ? fs.readFileSync(tmpLocalPath, 'utf-8') : null;

  assert.equal(afterWorkspace, beforeWorkspace);
  assert.equal(afterTmpLocal, beforeTmpLocal);
});
