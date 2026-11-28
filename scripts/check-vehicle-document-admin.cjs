require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const {load, root} = require('./lib/load-typescript.cjs');
const {requireMobileMediaWrite, withMobileMedia} = load(path.join(root, 'lib/server/mobile-record-media'));
const target = {entity:'vehicles', id:1, kind:'vehicle', referenceId:1};
const staff = {id:2, access_role:'custom', permissions:['vehicles.read','vehicles.write'], store_id:1, scope_all:false};
const admin = {...staff, access_role:'admin'};
assert.throws(() => requireMobileMediaWrite(staff, target, 'registration-front'), error => error.status === 403);
assert.doesNotThrow(() => requireMobileMediaWrite(admin, target, 'registration-front'));
withMobileMedia(staff, target, () => { throw Error('database should not be reached'); }).then(
  () => { throw Error('staff read unexpectedly succeeded'); },
  error => { assert.equal(error.status, 403); console.log('Vehicle document access verified.'); }
).catch(error => { console.error(error); process.exitCode=1; });
