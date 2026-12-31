const fs = require('fs');
const path = require('path');
const http = require('http');
const request = require('supertest');
const { createApp } = require('../app');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');

jest.mock('../services/youtubeKaraoke', () => ({
  verifyVideo: jest.fn(async () => ({ videoId: 'abcdefghijk', title: 'Video verificado' })),
  searchVideos: jest.fn(async () => [{ videoId: 'abcdefghijk', title: 'Video', channel: 'Canal' }])
}));
const Room = require('../models/Room');
const Player = require('../models/Player');
const { createHostCapabilityHash } = require('../middleware/socketAuthMiddleware');
const { registerKaraokeHandlers } = require('../socket/handlers/karaokeHandlers');
jest.setTimeout(30000);
let temp, mongo, server, io;
const clients = [];
beforeAll(async () => {
  temp = fs.mkdtempSync(path.join(__dirname, '../.tmp-karaoke-'));
  mongo = await MongoMemoryReplSet.create({
    binary: { downloadDir: path.join(__dirname, '../node_modules/.cache/t5-mongodb') },
    instanceOpts: [{ dbPath: temp }], replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' }
  });
  await mongoose.connect(mongo.getUri('karaoke_test'));
  const app = createApp({ networkPolicy: { mode: 'local', frontendOrigin: 'http://localhost:5173', allowedOrigins: ['http://localhost:5173'], trustProxyHops: 0 } });
  server = http.createServer(app);
  io = new Server(server, { transports: ['websocket'] });
  io.on('connection', socket => {
    socket.on('fixture-bind', async ({ code, id, tv }, done) => {
      socket.roomCode = code;
      socket.playerId = id;
      socket.tvAuthorized = !!tv;
      if (!tv) await Player.updateOne({ _id: id }, { $set: { socketId: socket.id } });
      socket.join(code);
      done();
    });
    registerKaraokeHandlers(io, socket);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
  clients.forEach(client => client.disconnect());
  if (io) await new Promise(resolve => io.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
});
async function clientFor(code, id, tv = false) {
  const client = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], forceNew: true });
  clients.push(client);
  await new Promise((resolve, reject) => { client.once('connect', resolve); client.once('connect_error', reject); });
  await new Promise(resolve => client.emit('fixture-bind', { code, id, tv }, resolve));
  return client;
}
const send = (client, event, payload) => new Promise((resolve, reject) => {
  client.timeout(5000).emit(event, payload, (error, result) => error ? reject(error) : resolve(result));
});
test('persists and synchronizes the queue, rejects forged controls and restores snapshots', async () => {
  require('../services/youtubeKaraoke').verifyVideo.mockResolvedValue({ videoId: 'abcdefghijk', title: 'Video verificado' });
  const roomId = new mongoose.Types.ObjectId();
  const hostId = new mongoose.Types.ObjectId();
  const anaId = new mongoose.Types.ObjectId();
  const luisId = new mongoose.Types.ObjectId();
  const capability = 'host-test-capability';
  await Room.create({ _id: roomId, code: 'KARA01', name: 'Fiesta', host: hostId, players: [hostId, anaId, luisId],
    gameState: 'finished', hostCapabilityHash: createHostCapabilityHash(capability, roomId) });
  await Player.create([
    { _id: hostId, room: roomId, name: 'Host', isHost: true },
    { _id: anaId, room: roomId, name: 'Ana' },
    { _id: luisId, room: roomId, name: 'Luis' }
  ]);
  const host = await clientFor('KARA01', String(hostId));
  const ana = await clientFor('KARA01', String(anaId));
  const luis = await clientFor('KARA01', String(luisId));
  const tv = await clientFor('KARA01', 'tv-display', true);
  const base = { roomCode: 'KARA01' };
  const h = { ...base, hostCapability: capability };
  const action = (client, data, act) => send(client, 'karaoke-action', { ...data, action: act });
  expect((await action(ana, base, { type: 'start' })).success).toBe(false);
  expect((await action(host, h, { type: 'start' })).success).toBe(true);
  const [one, two] = await Promise.all([
    action(ana, base, { type: 'request', song: 'Uno', artist: 'Artista' }),
    action(luis, base, { type: 'request', song: 'Dos', artist: 'Artista' })
  ]);
  expect(one.success && two.success).toBe(true);
  let state = (await send(tv, 'karaoke-state-get', base)).state;
  expect(state.requests).toHaveLength(2);
  const first = state.requests.find(item => item.playerName === 'Ana');
  expect((await action(luis, base, { type: 'cancel', id: first.id })).success).toBe(false);
  expect((await action(ana, base, { type: 'select', id: first.id, videoUrl: 'abcdefghijk' })).success).toBe(false);
  const selected = await action(host, h, { type: 'select', id: first.id, videoUrl: 'abcdefghijk' });
  if (!selected.success) throw new Error(selected.error);
  expect((await action(host, h, { type: 'play', id: first.id })).success).toBe(true);
  expect((await action(ana, base, { type: 'pause' })).success).toBe(false);
  expect((await action(host, h, { type: 'pause' })).success).toBe(true);
  expect((await action(host, h, { type: 'resume' })).success).toBe(true);
  expect((await action(tv, base, { type: 'finish', id: first.id })).success).toBe(true);
  state = (await send(luis, 'karaoke-state-get', base)).state;
  expect(state.requests.find(item => item.id === first.id).status).toBe('finished');
  expect((await action(host, h, { type: 'end' })).success).toBe(true);
  expect((await Room.findById(roomId)).gameState).toBe('finished');
  expect((await Room.findById(roomId)).karaoke.mode).toBe('bingo');

  // A fresh waiting room can start karaoke first, but Bingo must wait until it ends.
  await Room.updateOne({ _id: roomId }, { $set: { gameState: 'waiting' } });
  await Player.updateOne({ _id: anaId }, { $set: { cardNumber: 1 } });
  await Player.updateOne({ _id: luisId }, { $set: { cardNumber: 2 } });
  expect((await action(host, h, { type: 'start' })).success).toBe(true);
  const blocked = await request(server).post('/api/games/start').set('x-room-host-capability', capability).send({ roomId: String(roomId) });
  expect(blocked.status).toBe(409);
  expect(blocked.body.error).toMatch(/Finaliza el karaoke/);
  expect((await action(host, h, { type: 'end' })).success).toBe(true);
  const started = await request(server).post('/api/games/start').set('x-room-host-capability', capability).send({ roomId: String(roomId) });
  expect(started.status).toBe(200);
  expect((await Room.findById(roomId)).gameState).toBe('playing');
});
