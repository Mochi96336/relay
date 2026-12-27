import assert from 'node:assert/strict';
import test from 'node:test';

import { objectArrowCallbackCode, readSourceContract } from './support/source-contract.js';

const server = readSourceContract('src/server.ts');

test('a Source seek revokes the Robot mapping only once its authority is proven', () => {
  const block = objectArrowCallbackCode(server, 'infrastructureEventProtocol', 'sourceSeeked');
  const authenticated = block.indexOf('infrastructureCapability.authenticated(socket)');
  const fenced = block.indexOf('if (!sourceRuntime.canReportSeek(socket)) return;');
  const revoked = block.indexOf('revokeRobotContentMapping({');
  assert.ok(authenticated >= 0 && fenced > authenticated, 'a replaced Robot source must be fenced');
  assert.ok(revoked > fenced, 'nothing is torn down before the seek may be reported');

  // Its teardown belongs to that one transaction.
  assert.doesNotMatch(block, /robotPlayerOffset\.reset\(\)/);
  assert.doesNotMatch(block, /robotContentTimeline\.reset\(\)/);
  assert.doesNotMatch(block, /sourceRuntime\.invalidateMapping\(\)/);
  assert.doesNotMatch(block, /calibration\.discardPrimedContent\(\)/);
  assert.doesNotMatch(block, /calibration\.fail\(/);
  assert.doesNotMatch(block, /syncAppliedCalibration\(\)/);
});
