// Test harness: stands in for the core so plugin modules can load without a bot.
// - binds a minimal ctx (tests then stub individual ../src/host/* modules as needed)
// - uses the REAL core cancellation module, so cancellation semantics are tested
//   against what the plugin will run with. Set TORIKBOT_CORE to point elsewhere.
const path = require('node:path');
const corePath = process.env.TORIKBOT_CORE || path.resolve(__dirname, '../../../../core');
const hostConnection = path.resolve(__dirname, '../../src/host/connection');

// Core cancellation lazily requires core's bot/connection to reset sessions;
// forward that to whatever the test installed as the plugin's host connection.
const coreConnection = require.resolve(path.join(corePath, 'src/bot/connection'));
require.cache[coreConnection] = { id: coreConnection, filename: coreConnection, loaded: true,
  exports: new Proxy({}, { get: (_, key) => require(hostConnection)[key] }) };
const cancellation = require(path.join(corePath, 'src/tasks/cancellation'));

const fakeCtx = {
  apiVersion: 1, name: 'storage',
  bot: { getBot: () => null, getState: () => ({ status: 'offline' }), resetSession() {}, events: null, goals: {} },
  navigation: { navigate: async () => {}, ready: async () => {} },
  cancellation, db: null, log() {}, config: {}, lib: { answers: require(path.join(corePath, 'src/shared/answers')) },
  tasks: { active: () => [], busy: () => false, blocker: () => null, automationPaused: () => false }
};
require('../../src/host/bridge').bind(fakeCtx);
module.exports = { fakeCtx, cancellation, corePath };
