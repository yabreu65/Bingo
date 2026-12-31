import { useState, useEffect, useRef, useCallback } from 'react';
import { useGame } from '../../context/useGame';
import DeezerPlayer from '../Music/DeezerPlayer';
import { getRandomSongForChallenge } from '../../data/deezerSongs';
import { getKaraokeSongById } from '../../data/karaokeList';
import RecordingChallenge from '../Recording/RecordingChallenge';
import { resolveMultimediaPolicy, shouldRenderPlayerMedia, shouldUseExternalSources } from '../../utils/multimediaPolicy';
import './ChallengeModal.css';

const ChallengeModal = ({
  externalActiveChallenge = null,
  externalCompleteChallenge = null,
  externalGameId = null,
  externalRoomCode = null,
  externalPlayerId = null,
  externalPlayerName = null,
  externalPlayerCapability = null,
  externalTriviaResult = null,
  externalTimeLeft = null,
  roomConfig = null
}) => {
  const contextData = useGame();

  const activeChallenge = externalActiveChallenge || contextData.activeChallenge;
  const completeChallenge = externalCompleteChallenge || contextData.completeChallenge;
  const gameId = externalGameId || contextData.gameId;
  const roomCode = externalRoomCode || contextData.roomCode;
  const playerId = externalPlayerId || contextData.playerId;
  const playerName = externalPlayerName || contextData.playerName;
  const playerCapability = externalPlayerCapability || contextData.playerCapability;
  const multimediaPolicy = resolveMultimediaPolicy(roomConfig || contextData.room?.config);
  const canRenderLocalMedia = shouldRenderPlayerMedia(multimediaPolicy);
  const canUseExternalSources = shouldUseExternalSources(multimediaPolicy);
  const [selectedAnswer, setSelectedAnswer] = useState(null);
  const [showResult, setShowResult] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [timer, setTimer] = useState(0);
  const timerIntervalRef = useRef(null);
  const [deezerSong, setDeezerSong] = useState(null);
  const [karaokeSong, setKaraokeSong] = useState(null);
  const [currentLyricIndex, setCurrentLyricIndex] = useState(0);
  const [showRecording, setShowRecording] = useState(false);
  const [recordingCompleted, setRecordingCompleted] = useState(false);

  // Refs para los sonidos
  const applauseAudioRef = useRef(null);
  const donkeyAudioRef = useRef(null);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const result = externalTriviaResult?.result || externalTriviaResult;
    if (activeChallenge?.type === 'trivia' && result?.answer !== undefined) {
      setSelectedAnswer(result.answer);
      setShowResult(true);
    }
    if (activeChallenge?.type === 'riddle' && result?.answer !== undefined) {
      setSelectedAnswer(activeChallenge.data?.options?.indexOf(result.answer) ?? null);
      setSubmitted(true);
      setShowResult(true);
    }
  }, [activeChallenge, externalTriviaResult]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const startTimer = useCallback((initialTime) => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
    }

    setTimer(initialTime);
    const interval = setInterval(() => {
      setTimer(prev => {
        if (prev <= 1) {
          clearInterval(interval);
          timerIntervalRef.current = null;
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    timerIntervalRef.current = interval;
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (activeChallenge) {
      console.log('🎯 ChallengeModal received activeChallenge:', activeChallenge);
      console.log('🎯 Challenge type:', activeChallenge.type);
      console.log('🎯 Challenge data:', activeChallenge.data);

      setSelectedAnswer(null);
      setShowResult(false);
      setSubmitted(false);
      setCurrentLyricIndex(0);

      // Seleccionar canción de Deezer para challenges de baile, canto y grupo
      if (activeChallenge.type === 'dance' || activeChallenge.type === 'sing' || activeChallenge.type === 'group') {
        // Si el challenge viene con un deezerId específico del backend, usarlo
        if (activeChallenge.data?.deezerId) {
          setDeezerSong({ id: activeChallenge.data.deezerId });
        }
        // Si no, seleccionar una canción aleatoria apropiada
        else {
          const song = getRandomSongForChallenge(activeChallenge.type);
          setDeezerSong(song);
        }
        setKaraokeSong(null);
      }
      // Para karaoke, cargar la canción con letras
      else if (activeChallenge.type === 'karaoke') {
        const karaokeId = activeChallenge.data?.karaokeId;
        if (karaokeId) {
          const song = getKaraokeSongById(karaokeId) || {
            title: activeChallenge.title || activeChallenge.data || 'Karaoke',
            artist: activeChallenge.artist || '',
            localFile: activeChallenge.localFile
          };
          setKaraokeSong(song);
          // No usar Deezer para karaoke, usaremos YouTube
          setDeezerSong(null);
        }
      } else {
        setDeezerSong(null);
        setKaraokeSong(null);
      }

      // Use the server's configured duration; legacy challenges retain a fallback.
      const fallbackDurations = { dance: 30, sing: 30, group: 45, karaoke: 60 };
      const fallback = fallbackDurations[activeChallenge.type];
      if (fallback) {
        const configuredDuration = Number(activeChallenge.duration);
        const duration = Number.isFinite(configuredDuration) && configuredDuration > 0
          ? configuredDuration : fallback;
        setTimer(duration);
        startTimer(duration);
      }
    } else {
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
      setDeezerSong(null);
      setKaraokeSong(null);
    }

    return () => {
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
    };
  }, [activeChallenge, startTimer]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const displayedTimer = Number.isFinite(externalTimeLeft) && externalTimeLeft >= 0 ? externalTimeLeft : timer;

  // Auto-scroll de letras para karaoke
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (activeChallenge?.type === 'karaoke' && karaokeSong?.lyrics && displayedTimer > 0) {
      const totalLines = karaokeSong.lyrics.length;
      if (totalLines === 0) return;

      const KARAOKE_DURATION = Number(activeChallenge.duration) || 60;
      const timePerLine = KARAOKE_DURATION / totalLines;
      const elapsed = KARAOKE_DURATION - displayedTimer;
      const newIndex = Math.min(
        Math.floor(elapsed / timePerLine),
        totalLines - 1
      );

      setCurrentLyricIndex(newIndex);
    }
  }, [displayedTimer, karaokeSong, activeChallenge]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleTriviaAnswer = (answerIndex) => {
    if (showResult) return;

    setSelectedAnswer(answerIndex);
    // Determinar si la respuesta es correcta
    const hasLocalAnswer = Number.isInteger(activeChallenge?.data?.correct);
    const isCorrect = hasLocalAnswer ? answerIndex === activeChallenge.data.correct : null;
    setShowResult(hasLocalAnswer);

    // IMPORTANTE: Emitir INMEDIATAMENTE la respuesta para sincronizar con TV
    console.log('📤 Emitting answer immediately for TV sync');
    completeChallenge(true, answerIndex);

    // Reproducir el sonido correspondiente
    const audioToPlay = hasLocalAnswer
      ? (isCorrect ? applauseAudioRef.current : donkeyAudioRef.current)
      : null;

    if (audioToPlay) {
      audioToPlay.currentTime = 0; // Reiniciar el audio
      audioToPlay.play()
        .then(() => {
          console.log(`🔊 Playing ${isCorrect ? 'applause' : 'donkey'} sound`);
        })
        .catch(err => {
          console.error('Error playing sound:', err);
        });
    }
  };

  const handleComplete = () => {
    // Para trivias, ya se llamó completeChallenge en handleTriviaAnswer
    if (activeChallenge.type !== 'trivia' && !submitted) {
      if (activeChallenge.type === 'group') setSubmitted(true);
      completeChallenge(true);
    }
  };

  const handleRiddleAnswer = (index) => {
    if (submitted) return;
    setSelectedAnswer(index);
    setSubmitted(true);
    completeChallenge(true, index);
  };

  const handleRecordingComplete = (recording) => {
    console.log('Grabación completada:', recording);
    setRecordingCompleted(true);
    setShowRecording(false);
  };

  const handleRecordingError = (error) => {
    console.error('Error en grabación:', error);
  };

  const toggleRecording = () => {
    setShowRecording(!showRecording);
  };

  if (!activeChallenge) return null;

  const { type, player, data } = activeChallenge;

  return (
    <div className="challenge-modal pf-challenge-modal" role="dialog" aria-modal="true" aria-label="Reto activo">
      {/* Elementos de audio ocultos para sonidos de trivia */}
      <audio ref={applauseAudioRef} src="/sounds/aplauso.mp3" preload="auto" />
      <audio ref={donkeyAudioRef} src="/sounds/burro.mp3" preload="auto" />

      <div className="challenge-content">
        <div className="challenge-header">🎯 ¡RETO!</div>

        <div className="challenge-player">
          👤 {type === 'group' ? '¡TODOS LOS JUGADORES!' : player.name}
        </div>

        <div className={`challenge-type challenge-type-${type}`}>
          {type === 'trivia' && '🧠 TRIVIA NAVIDEÑA'}
          {type === 'dance' && '💃 RETO DE BAILE'}
          {type === 'sing' && '🎤 RETO DE CANTO'}
          {type === 'group' && '👥 RETO GRUPAL'}
          {type === 'karaoke' && '🎤 MODO KARAOKE'}
          {type === 'riddle' && '🧩 ADIVINANZA'}
        </div>

        {/* TRIVIA */}
        {type === 'trivia' && (
          <>
            {/* Validación de datos */}
            {!data || !data.question || !data.options ? (
              <div className="challenge-description" style={{ color: 'red' }}>
                ⚠️ Error: Datos de trivia no disponibles
                <br />
                <small>data: {JSON.stringify(data)}</small>
              </div>
            ) : (
              <>
                <div className="challenge-description">
                  {data.question}
                </div>

                <div className="trivia-options">
                  {data.options.map((option, index) => (
                    <button
                      key={index}
                      className={`trivia-option ${
                        showResult && externalTriviaResult?.isCorrect && index === selectedAnswer
                          ? 'correct'
                          : showResult && externalTriviaResult && !externalTriviaResult.isCorrect && index === selectedAnswer
                          ? 'incorrect'
                          : showResult && !externalTriviaResult && index === data.correct
                          ? 'correct'
                          : showResult && !externalTriviaResult && index === selectedAnswer
                          ? 'incorrect'
                          : ''
                      } ${selectedAnswer === index ? 'selected' : ''}`}
                      onClick={() => handleTriviaAnswer(index)}
                      disabled={showResult}
                    >
                      {option}
                    </button>
                  ))}
                </div>

                {showResult && (
                  <div className={`trivia-result ${(externalTriviaResult?.isCorrect ?? selectedAnswer === data.correct) ? 'correct' : 'incorrect'}`}>
                    {(externalTriviaResult?.isCorrect ?? selectedAnswer === data.correct)
                      ? '✅ ¡CORRECTO! ¡Muy bien!'
                      : '❌ ¡INCORRECTO!'}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {/* ADIVINANZA */}
        {type === 'riddle' && (
          <>
            <div className="challenge-description">{data?.prompt || activeChallenge.text}</div>
            {Array.isArray(data?.options) && data.options.length >= 2 ? (
              <div className="trivia-options" aria-label="Opciones de adivinanza">
                {data.options.map((option, index) => (
                  <button type="button" key={index} className={`trivia-option ${selectedAnswer === index ? 'selected' : ''}`}
                    onClick={() => handleRiddleAnswer(index)} disabled={submitted}>
                    {option}
                  </button>
                ))}
              </div>
            ) : <p role="status">Adivinanza no disponible: faltan opciones. Esperá a que termine el tiempo.</p>}
            {externalTriviaResult?.result && typeof externalTriviaResult.result.success === 'boolean' && (
              <div className={`trivia-result ${externalTriviaResult.result.success ? 'correct' : 'incorrect'}`}>
                {externalTriviaResult.result.success ? '✅ ¡Respuesta correcta!' : '❌ Respuesta incorrecta'}
              </div>
            )}
          </>
        )}

        {/* BAILE */}
        {type === 'dance' && (
          <>
            <div className="challenge-description">{data}</div>

            {/* Reproductor de Deezer */}
            {deezerSong && canUseExternalSources && (
              <div className="challenge-music-player">
                <DeezerPlayer
                  trackId={deezerSong.id}
                  autoPlay={true}
                  showControls={true}
                  className="mb-4"
                />
              </div>
            )}
            {deezerSong && !canUseExternalSources && (
              <p className="challenge-music-unavailable" role="status">La música no está disponible ahora en esta modalidad.</p>
            )}

            <div className="challenge-timer">
              ⏱️ {displayedTimer > 0 ? `${displayedTimer} segundos` : '¡Tiempo terminado!'}
            </div>

            {/* Botón para mostrar/ocultar grabación */}
            <button
              className="btn-toggle-recording"
              onClick={toggleRecording}
              style={{ marginBottom: '15px' }}
            >
              {showRecording ? '📹 Ocultar Grabación' : '📹 Grabar Actuación'}
            </button>

            {/* Componente de grabación */}
            {showRecording && gameId && roomCode && playerId && playerName && (
              <RecordingChallenge
                gameId={gameId}
                roomCode={roomCode}
                playerId={playerId}
                playerName={playerName}
                playerCapability={playerCapability}
                challengeType={type}
                challengeText={data}
                onRecordingComplete={handleRecordingComplete}
                onRecordingError={handleRecordingError}
              />
            )}

            {recordingCompleted && (
              <div className="recording-success">
                ✅ ¡Grabación guardada exitosamente!
              </div>
            )}

            <button className="btn-close-challenge" onClick={handleComplete}>
              Completar Reto
            </button>
          </>
        )}

        {/* CANTO */}
        {type === 'sing' && (
          <>
            <div className="challenge-description">{data}</div>

            {/* Reproductor de Deezer */}
            {deezerSong && canUseExternalSources && (
              <div className="challenge-music-player">
                <DeezerPlayer
                  trackId={deezerSong.id}
                  autoPlay={true}
                  showControls={true}
                  className="mb-4"
                />
              </div>
            )}
            {deezerSong && !canUseExternalSources && (
              <p className="challenge-music-unavailable" role="status">La música no está disponible ahora en esta modalidad.</p>
            )}

            <div className="challenge-timer">
              ⏱️ {displayedTimer > 0 ? `${displayedTimer} segundos` : '¡Tiempo terminado!'}
            </div>

            <button className="btn-close-challenge" onClick={handleComplete} disabled={submitted}>
              {submitted ? 'Respuesta enviada' : 'Completar Reto'}
            </button>
          </>
        )}

        {/* GRUPAL */}
        {type === 'group' && (
          <>
            <div className="challenge-description">{data}</div>

            {/* Reproductor de Deezer */}
            {deezerSong && canUseExternalSources && (
              <div className="challenge-music-player">
                <DeezerPlayer
                  trackId={deezerSong.id}
                  autoPlay={true}
                  showControls={true}
                  className="mb-4"
                />
              </div>
            )}
            {deezerSong && !canUseExternalSources && (
              <p className="challenge-music-unavailable" role="status">La música no está disponible ahora en esta modalidad.</p>
            )}

            <div className="challenge-timer">
              ⏱️ {displayedTimer > 0 ? `${displayedTimer} segundos` : '¡Tiempo terminado!'}
            </div>

            <button className="btn-close-challenge" onClick={handleComplete}>
              Completar Reto
            </button>
          </>
        )}

        {/* KARAOKE */}
        {type === 'karaoke' && (
          <>
            {/* Título y artista de la canción */}
            {karaokeSong && (
              <div className="karaoke-song-info">
                <div className="karaoke-title">{karaokeSong.title}</div>
                <div className="karaoke-artist">{karaokeSong.artist}</div>
              </div>
            )}

            {/* Reproductor de video local */}
            {karaokeSong?.localFile && canRenderLocalMedia && (
              <div className="karaoke-video-player">
                <video
                  src={`/music/karaoke/${karaokeSong.localFile}`}
                  controls
                  autoPlay
                  style={{
                    width: '100%',
                    maxHeight: '400px',
                    borderRadius: '8px',
                    marginBottom: '15px'
                  }}
                />
              </div>
            )}

            {/* Mensaje si no hay video */}
            {!karaokeSong?.localFile && (
              <div className="karaoke-no-video">
                <p>📹 Video local no disponible</p>
                <p className="text-sm">Podés continuar el reto sin reproducción.</p>
              </div>
            )}
            {karaokeSong?.localFile && !canRenderLocalMedia && (
              <div className="karaoke-no-video" role="status">
                <p>La reproducción está centralizada en la TV para esta sala.</p>
                <p className="text-sm">Podés continuar el reto desde este dispositivo.</p>
              </div>
            )}

            {/* Letras del karaoke con scroll automático */}
            {karaokeSong?.lyrics && karaokeSong.lyrics.length > 0 && (
              <div className="karaoke-lyrics-container">
                {karaokeSong.lyrics.map((line, index) => (
                  <div
                    key={index}
                    className={`karaoke-lyric-line ${
                      index === currentLyricIndex
                        ? 'active'
                        : index < currentLyricIndex
                        ? 'past'
                        : 'future'
                    }`}
                  >
                    {line || '\u00A0'}
                  </div>
                ))}
              </div>
            )}

            {/* Mensaje si no hay letras disponibles */}
            {(!karaokeSong?.lyrics || karaokeSong.lyrics.length === 0) && (
              <div className="karaoke-no-lyrics">
                <p>🎵 ¡Canta esta canción!</p>
                <p className="text-sm">(Letras no disponibles - ¡improvisa!)</p>
              </div>
            )}

            <div className="challenge-timer">
              ⏱️ {displayedTimer > 0 ? `${displayedTimer} segundos` : '¡Tiempo terminado!'}
            </div>

            {/* Botón para mostrar/ocultar grabación */}
            <button
              className="btn-toggle-recording"
              onClick={toggleRecording}
              style={{ marginBottom: '15px' }}
            >
              {showRecording ? '📹 Ocultar Grabación' : '📹 Grabar Actuación'}
            </button>

            {/* Componente de grabación */}
            {showRecording && gameId && roomCode && playerId && playerName && (
              <RecordingChallenge
                gameId={gameId}
                roomCode={roomCode}
                playerId={playerId}
                playerName={playerName}
                playerCapability={playerCapability}
                challengeType={type}
                challengeText={karaokeSong?.title || data}
                onRecordingComplete={handleRecordingComplete}
                onRecordingError={handleRecordingError}
              />
            )}

            {recordingCompleted && (
              <div className="recording-success">
                ✅ ¡Grabación guardada exitosamente!
              </div>
            )}

            <button className="btn-close-challenge" onClick={handleComplete}>
              Completar Karaoke
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export default ChallengeModal;
