const mongoose = require('mongoose');

const roomSchema = new mongoose.Schema({
  code: {
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true
  },
  name: {
    type: String,
    required: true,
    trim: true
  },
  host: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Player',
    required: true
  },
  hostCapabilityHash: {
    type: String,
    select: false
  },
  tvCapabilityHash: {
    type: String,
    select: false
  },
  tvAuthorization: {
    linkTokenHash: {
      type: String,
      select: false
    },
    linkExpiresAt: Date,
    linkClaimedAt: Date,
    sessionTokenHash: {
      type: String,
      select: false
    },
    sessionExpiresAt: Date,
    sessionLastSeenAt: Date,
    revokedAt: Date
  },
  players: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Player'
  }],
  gameState: {
    type: String,
    enum: ['waiting', 'playing', 'paused', 'finished'],
    default: 'waiting'
  },
  config: {
    timeBetweenNumbers: { type: Number, default: 30 },
    karaokeDuration: { type: Number, min: 30, max: 600, default: 60 },
    challengeMusicStartSeconds: { type: Number, min: 0, max: 180, default: 20 },
    danceDurationSeconds: { type: Number, min: 10, max: 120, default: 30 },
    groupDurationSeconds: { type: Number, min: 10, max: 120, default: 45 },
    challengeEffectsMuted: { type: Boolean, default: false },
    challengeFrequency: { type: Number, default: 3 },
    enabledChallengeTypes: {
      trivia: { type: Boolean, default: true },
      riddle: { type: Boolean, default: true },
      dance: { type: Boolean, default: true },
      sing: { type: Boolean, default: false },
      group: { type: Boolean, default: true },
      karaoke: { type: Boolean, default: true }
    },
    gameMode: {
      type: String,
      enum: ['line', 'fourCorners', 'centralCross', 'full'],
      default: 'full'
    },
    gameModes: [{ type: String, enum: ['line', 'fourCorners', 'centralCross', 'full'] }],
    tieBreakEnabled: { type: Boolean, default: false },
    maxPlayers: { type: Number, default: 50 },
    automaticCards: { type: Boolean, default: false },
    eventName: { type: String, trim: true, maxlength: 160, default: '' },
    resultVisibility: { type: String, enum: ['public', 'organizer'], default: 'public' },
    activePlaylist: { type: mongoose.Schema.Types.ObjectId, ref: 'Playlist', default: null },
    managedContentEnabled: { type: Boolean, default: false },
    eventMode: {
      type: String,
      enum: ['LEGACY', 'LOCAL', 'REMOTE_PRESENTIAL', 'DISTRIBUTED']
    },
    multimediaPolicy: {
      primarySurface: {
        type: String,
        enum: ['tv', 'players', 'both']
      },
      tvMediaSource: {
        type: String,
        enum: ['SERVER', 'LOCAL_TV'],
        default: 'SERVER'
      },
      playerPlayback: {
        type: String,
        enum: ['disabled', 'optional', 'required']
      },
      allowExternalSources: Boolean
    }
  },
  // Karaoke persists independently of the completed Bingo game and its cards.
  karaoke: {
    type: mongoose.Schema.Types.Mixed,
    default: () => ({ mode: 'bingo', revision: 0, currentId: null, playback: 'stopped', requests: [] })
  },
  currentGame: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Game'
  },
  isActive: {
    type: Boolean,
    default: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  lastActivity: {
    type: Date,
    default: Date.now
  },
  spotifyPlaylist: {
    id: String,
    name: String,
    uri: String
  },
  youtubePlaylist: {
    id: String,
    name: String
  },
  musicState: {
    currentSongId: { type: Number, default: null },
    currentSongIndex: { type: Number, default: 0 },
    isPlaying: { type: Boolean, default: false },
    volume: { type: Number, default: 0.5 },
    currentTime: { type: Number, default: 0 },
    lastUpdated: { type: Date, default: Date.now }
  },
  // Jugadores manuales (con cartones impresos #186-200)
  manualPlayers: [{
    playerId: {
      type: String,
      required: true
    },
    playerName: {
      type: String,
      required: true,
      trim: true
    },
    cardNumber: {
      type: Number,
      required: true,
      min: 186,
      max: 200
    },
    matrixVersion: {
      type: String,
      default: 'v1-column-major'
    },
    assignedAt: {
      type: Date,
      default: Date.now
    }
  }],
  // Cartones reservados (para evitar duplicados)
  reservedCards: {
    type: [Number],
    default: []
  }
}, {
  timestamps: true
});

// Generar código único para la sala
roomSchema.statics.generateUniqueCode = async function() {
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code;
  let exists = true;

  while (exists) {
    code = '';
    for (let i = 0; i < 6; i++) {
      code += characters.charAt(Math.floor(Math.random() * characters.length));
    }
    const room = await this.findOne({ code });
    exists = !!room;
  }

  return code;
};

module.exports = mongoose.model('Room', roomSchema);
