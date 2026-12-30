const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const Room = require('../models/Room');
const Player = require('../models/Player');
require('../models/Game');
const routes = require('../routes/roomRoutes');
const { getCard } = require('../utils/bingoCards');

jest.setTimeout(120000);
const app = express();
app.use(express.json());
app.use('/api/rooms', routes);
let mongo;
beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('automatic_card'));
  await Player.init();
  await Room.init();
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
const create = config => request(app).post('/api/rooms/create').send({ hostName: 'Host', config });
const join = code => request(app).post('/api/rooms/join').send({ roomCode: code, playerName: 'Ana', admissionToken: `${code}.${crypto.randomBytes(32).toString('base64url')}` });
const select = (code, guest, body) => request(app).post(`/api/rooms/${code}/select-card`).set('x-player-capability', guest.playerCapability).send({ playerId: guest.player._id, ...body });

test('manual is the default; automatic selection requires explicit room opt in', async () => {
  const created = await create({});
  expect(created.status).toBe(200);
  expect(created.body.room.config.automaticCards).toBe(false);
  const code = created.body.room.code;
  const guest = (await join(code)).body;
  const denied = await select(code, guest, { automatic: true });
  expect(denied.status).toBe(403);
  expect(denied.body.error).toBe('La asignación automática no está habilitada');
  const chosen = await select(code, guest, { cardNumber: 42 });
  expect(chosen.status).toBe(200);
  expect(chosen.body.cardNumber).toBe(42);
});

test('automatic allocation and selecting the same delivered card cannot both claim it', async () => {
  const created = await create({ automaticCards: true, maxPlayers: 3 });
  const code = created.body.room.code;
  const a = (await join(code)).body;
  const b = (await join(code)).body;
  const [automatic, manual] = await Promise.all([
    select(code, a, { automatic: true }), select(code, b, { cardNumber: 1 })
  ]);
  expect(automatic.status).toBe(200);
  if (manual.status === 200) expect(automatic.body.cardNumber).not.toBe(1);
  else { expect(manual.status).toBe(400); expect(automatic.body.cardNumber).toBe(1); }
});

test('full rooms reject admission without changing the occupied player or card', async () => {
  const created = await create({ automaticCards: true, maxPlayers: 2 });
  const code = created.body.room.code;
  const guests = await Promise.all([join(code), join(code)]);
  const card = await select(code, guests[0].body, { automatic: true });
  expect(card.status).toBe(200);
  const denied = await join(code);
  expect(denied.status).toBe(400);
  expect(denied.body).toEqual({ error: 'Sala llena' });
  const retry = await select(code, guests[0].body, { automatic: true });
  expect(retry.body.cardNumber).toBe(card.body.cardNumber);
  expect(retry.body.bingoCard).toEqual(card.body.bingoCard);
});

test('exhausting all 200 cards rejects allocation without changing the guest or room', async () => {
  const created = await create({ automaticCards: true, maxPlayers: 201 });
  const code = created.body.room.code;
  for (let number = 1; number <= 200; number++) {
    const guest = await join(code);
    expect(guest.status).toBe(200);
    const assigned = await select(code, guest.body, { automatic: true });
    expect(assigned.status).toBe(200);
    expect(assigned.body.cardNumber).toBe(number);
  }
  const guest = await join(code);
  const before = await request(app).get(`/api/rooms/${code}`);
  const denied = await select(code, guest.body, { automatic: true });
  expect(denied.status).toBe(409);
  expect(denied.body).toEqual({ error: 'No quedan cartones disponibles' });
  const after = await request(app).get(`/api/rooms/${code}`);
  expect(after.body.room.players).toEqual(before.body.room.players);
  expect(after.body.room.reservedCards).toEqual(before.body.room.reservedCards);
});

test('automatic requests serialize with each other and recover the same assigned card', async () => {
  const created = await create({ automaticCards: true, maxPlayers: 20 });
  expect(created.body.room.config.automaticCards).toBe(true);
  const code = created.body.room.code;
  const guests = await Promise.all(Array.from({ length: 8 }, () => join(code)));
  expect(guests.every(response => response.status === 200)).toBe(true);
  const assigned = await Promise.all(guests.map(response => select(code, response.body, { automatic: true })));
  expect(assigned.every(response => response.status === 200)).toBe(true);
  expect(new Set(assigned.map(response => response.body.cardNumber)).size).toBe(8);
  for (const response of assigned) expect(response.body.bingoCard.matrix).toEqual(getCard(response.body.cardNumber));
  const again = await select(code, guests[0].body, { automatic: true });
  expect(again.status).toBe(200);
  expect(again.body.cardNumber).toBe(assigned[0].body.cardNumber);
});
