const { z } = require('zod');
const objectIdSchema = z.string().regex(/^[a-fA-F0-9]{24}$/, 'El ID debe ser un ObjectId válido');

/**
 * Schema para crear una sala
 */
const createRoomSchema = z.object({
  body: z.object({
    hostName: z.string()
      .min(1, 'El nombre del host es requerido')
      .max(50, 'El nombre del host no puede exceder 50 caracteres')
      .regex(/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s]+$/, 'El nombre solo puede contener letras, números y espacios'),

    config: z.object({
      automaticCards: z.boolean().optional(),
      timeBetweenNumbers: z.number()
        .int('El tiempo debe ser un número entero')
        .min(5, 'El tiempo mínimo entre números es 5 segundos')
        .max(120, 'El tiempo máximo entre números es 120 segundos')
        .optional()
        .default(30),

      challengeFrequency: z.number()
        .int('La frecuencia debe ser un número entero')
        .min(1, 'La frecuencia mínima de challenges es 1')
        .max(10, 'La frecuencia máxima de challenges es 10')
        .optional()
        .default(3),

      maxPlayers: z.number()
        .int('El máximo de jugadores debe ser un número entero')
        .min(2, 'El mínimo de jugadores es 2')
        .max(500, 'El máximo de jugadores es 500')
        .optional(),

      gameMode: z.enum(['line', 'fourCorners', 'centralCross', 'full']).optional(),
      gameModes: z.array(z.enum(['line', 'fourCorners', 'centralCross', 'full'])).min(1).max(3).refine(modes => new Set(modes).size === modes.length && (!modes.includes('full') || modes.length === 1), 'Cartón completo es exclusivo').optional(),

      tieBreakEnabled: z.boolean().optional().default(false),
      eventName: z.string().max(160).optional(),
      resultVisibility: z.enum(['public', 'organizer']).optional(),
      activePlaylist: objectIdSchema.nullable().optional(),
      managedContentEnabled: z.boolean().optional(),
      eventMode: z.enum(['LOCAL', 'REMOTE_PRESENTIAL', 'DISTRIBUTED']).optional(),
      multimediaPolicy: z.object({
        primarySurface: z.enum(['tv', 'players', 'both']).optional(),
        tvMediaSource: z.enum(['SERVER', 'LOCAL_TV']).optional(),
        playerPlayback: z.enum(['disabled', 'optional', 'required']).optional(),
        allowExternalSources: z.boolean().optional()
      }).optional(),
      enabledChallengeTypes: z.object({
        trivia: z.boolean().optional(),
        riddle: z.boolean().optional(),
        dance: z.boolean().optional(),
        sing: z.boolean().optional(),
        group: z.boolean().optional(),
        karaoke: z.boolean().optional()
      }).optional()
    }).optional()
  })
});

/**
 * Schema para unirse a una sala
 */
const joinRoomSchema = z.object({
  body: z.object({
    admissionToken: z.string().regex(/^[A-Z0-9]{6}\.[A-Za-z0-9_-]{43}$/, 'Clave de admisión inválida'),
    playerName: z.string()
      .min(1, 'El nombre del jugador es requerido')
      .max(50, 'El nombre del jugador no puede exceder 50 caracteres')
      .regex(/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s]+$/, 'El nombre solo puede contener letras, números y espacios'),

    roomCode: z.string()
      .length(6, 'El código de sala debe tener exactamente 6 caracteres')
      .regex(/^[A-Z0-9]+$/, 'El código de sala solo puede contener mayúsculas y números')
  }),

  params: z.object({
    code: z.string()
      .length(6, 'El código de sala debe tener exactamente 6 caracteres')
      .regex(/^[A-Z0-9]+$/, 'El código de sala solo puede contener mayúsculas y números')
      .optional()
  }).optional()
});

/**
 * Schema para obtener información de una sala
 */
const getRoomSchema = z.object({
  params: z.object({
    code: z.string()
      .length(6, 'El código de sala debe tener exactamente 6 caracteres')
      .regex(/^[A-Z0-9]+$/, 'El código de sala solo puede contener mayúsculas y números')
  })
});

/**
 * Schema para seleccionar cartón
 */
const selectCardSchema = z.object({
  params: z.object({
    code: z.string()
      .length(6, 'El código de sala debe tener exactamente 6 caracteres')
      .regex(/^[A-Z0-9]+$/, 'El código de sala solo puede contener mayúsculas y números')
  }),

  body: z.object({
    playerId: objectIdSchema,

    cardNumber: z.number()
      .int('El número de cartón debe ser un entero')
      .min(1, 'El número de cartón mínimo es 1')
      .max(200, 'El número de cartón máximo es 200').optional(),
    automatic: z.literal(true).optional()
  }).refine(body => (body.cardNumber !== undefined) !== (body.automatic === true), 'Indica un cartón o asignación automática')
});

/**
 * Schema para actualizar configuración de sala
 */
const updateConfigSchema = z.object({
  params: z.object({
    code: z.string()
      .length(6, 'El código de sala debe tener exactamente 6 caracteres')
      .regex(/^[A-Z0-9]+$/, 'El código de sala solo puede contener mayúsculas y números')
  }),

  body: z.object({
    config: z.object({
      timeBetweenNumbers: z.number()
        .int('El tiempo debe ser un número entero')
        .min(5, 'El tiempo mínimo entre números es 5 segundos')
        .max(120, 'El tiempo máximo entre números es 120 segundos')
        .optional(),

      karaokeDuration: z.number()
        .int('La duración del karaoke debe ser un número entero')
        .min(30, 'La duración mínima del karaoke es 30 segundos')
        .max(600, 'La duración máxima del karaoke es 600 segundos')
        .optional(),

      challengeMusicStartSeconds: z.number().int().min(0).max(180).optional(),
      danceDurationSeconds: z.number().int().min(10).max(120).optional(),
      groupDurationSeconds: z.number().int().min(10).max(120).optional(),
      challengeEffectsMuted: z.boolean().optional(),

      challengeFrequency: z.number()
        .int('La frecuencia debe ser un número entero')
        .min(1, 'La frecuencia mínima de challenges es 1')
        .max(10, 'La frecuencia máxima de challenges es 10')
        .optional(),

      maxPlayers: z.number()
        .int('El máximo de jugadores debe ser un número entero')
        .min(2, 'El mínimo de jugadores es 2')
        .max(500, 'El máximo de jugadores es 500')
        .optional(),

      gameMode: z.enum(['line', 'fourCorners', 'centralCross', 'full']).optional(),
      gameModes: z.array(z.enum(['line', 'fourCorners', 'centralCross', 'full'])).min(1).max(3).refine(modes => new Set(modes).size === modes.length && (!modes.includes('full') || modes.length === 1), 'Cartón completo es exclusivo').optional(),

      tieBreakEnabled: z.boolean().optional(),
      eventName: z.string().max(160).optional(),
      resultVisibility: z.enum(['public', 'organizer']).optional(),
      activePlaylist: objectIdSchema.nullable().optional(),
      managedContentEnabled: z.boolean().optional(),
      eventMode: z.enum(['LOCAL', 'REMOTE_PRESENTIAL', 'DISTRIBUTED']).optional(),
      multimediaPolicy: z.object({
        primarySurface: z.enum(['tv', 'players', 'both']).optional(),
        tvMediaSource: z.enum(['SERVER', 'LOCAL_TV']).optional(),
        playerPlayback: z.enum(['disabled', 'optional', 'required']).optional(),
        allowExternalSources: z.boolean().optional()
      }).optional(),
      enabledChallengeTypes: z.object({
        trivia: z.boolean().optional(),
        riddle: z.boolean().optional(),
        dance: z.boolean().optional(),
        sing: z.boolean().optional(),
        group: z.boolean().optional(),
        karaoke: z.boolean().optional()
      }).optional()
    })
  })
});

/**
 * Schema para reconectar a una sala
 */
const reconnectSchema = z.object({
  params: z.object({
    code: z.string()
      .length(6, 'El código de sala debe tener exactamente 6 caracteres')
      .regex(/^[A-Z0-9]+$/, 'El código de sala solo puede contener mayúsculas y números')
  }),

  body: z.object({
    playerId: objectIdSchema
  })
});

const tvAuthorizationParams = z.object({
  code: z.string()
    .length(6, 'El código de sala debe tener exactamente 6 caracteres')
    .regex(/^[A-Z0-9]+$/, 'El código de sala debe tener exactamente 6 caracteres')
});

const tvAuthorizationToken = z.string()
  .regex(/^[A-Za-z0-9_-]{43}$/, 'Token de TV inválido');

const createTvAuthorizationSchema = z.object({
  params: tvAuthorizationParams
});

const claimTvAuthorizationSchema = z.object({
  params: tvAuthorizationParams,
  body: z.object({ token: tvAuthorizationToken })
});

const renewTvAuthorizationSchema = z.object({
  params: tvAuthorizationParams
});

const revokeTvAuthorizationSchema = z.object({
  params: tvAuthorizationParams
});

module.exports = {
  createRoomSchema,
  joinRoomSchema,
  getRoomSchema,
  selectCardSchema,
  updateConfigSchema,
  reconnectSchema,
  createTvAuthorizationSchema,
  claimTvAuthorizationSchema,
  renewTvAuthorizationSchema,
  revokeTvAuthorizationSchema
};
