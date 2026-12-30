import { lazy, Suspense, useState, useEffect, useRef, useCallback } from 'react';
import { Toaster } from 'react-hot-toast';
import toast from 'react-hot-toast';
import { useGame } from './context/useGame';
import { useSocket } from './context/useSocket';
import { API_URL } from './config/api';
import { isTVAuthorizationToken, listenForTVAuthorization } from './utils/tvAuthorization';
import { canRestorePlayerEntrySession, resolveEntryRoute } from './utils/entryRoutes';
import './App.css';

const STORAGE_KEY = 'bingo_session';

const RegistrationScreen = lazy(() => import('./components/Registration/RegistrationScreen'));
const GameScreen = lazy(() => import('./components/Game/GameScreen'));
const RoomSetup = lazy(() => import('./components/Room/RoomSetup'));
const CardSelection = lazy(() => import('./components/Room/CardSelection'));
const OrganizerDashboard = lazy(() => import('./components/Organizer/OrganizerDashboard'));
const PlayerCardView = lazy(() => import('./components/Player/PlayerCardView'));
const LandingPage = lazy(() => import('./components/Landing/LandingPage'));
const TVDisplay = lazy(() => import('./components/TVDisplay/TVDisplay'));
const QuickJoin = lazy(() => import('./components/Room/QuickJoin'));

const LoadingScreen = () => (
  <div className="app">
    <div className="reconnecting-screen">
      <div className="reconnecting-container">
        <div className="spinner-large"></div>
        <p>Cargando...</p>
      </div>
    </div>
  </div>
);

function App() {
  const { gameState } = useGame();
  const { socket, leaveRoom } = useSocket();
  const [showLanding, setShowLanding] = useState(true);
  const [mode, setMode] = useState(null); // 'single' or 'multi'
  const [roomData, setRoomData] = useState(null);
  const [tvCapability, setTvCapability] = useState(null);
  const [tvSessionToken, setTvSessionToken] = useState(null);
  const [tvAuthorizationError, setTvAuthorizationError] = useState(null);
  const [tvAuthorizationRetry, setTvAuthorizationRetry] = useState(0);
  const tvAuthorizationRequests = useRef(new Set());
  const tvRevoked = useRef(false);
  const [cardSelected, setCardSelected] = useState(false);
  const [inWaitingRoom, setInWaitingRoom] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(true);
  const [recoveryError, setRecoveryError] = useState(false);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const [showReconnectPrompt, setShowReconnectPrompt] = useState(false);
  const [savedSessionData, setSavedSessionData] = useState(null);
  const currentSession = useRef({ roomData, leaveRoom });
  currentSession.current = { roomData, leaveRoom };

  const handleSessionInvalid = useCallback(({ roomCode, playerId }) => {
    const current = currentSession.current;
    if (current.roomData?.roomCode !== roomCode || current.roomData.playerId !== playerId) return;
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (Boolean(stored?.isHost) === Boolean(current.roomData.isHost) && stored?.roomCode === roomCode && stored.playerId === playerId) localStorage.removeItem(STORAGE_KEY);
    } catch { /* Do not erase a session we cannot identify. */ }
    current.leaveRoom?.();
    setRoomData(null);
    setMode(null);
    setCardSelected(false);
    setInWaitingRoom(false);
    setShowLanding(true);
    toast.error('La sesión ya no es válida. Volvé a unirte a la sala.');
  }, []);

  const entryRoute = resolveEntryRoute(window.location);
  const tvRoomCode = entryRoute.type === 'tv' ? entryRoute.roomCode : null;
  const tvToken = entryRoute.type === 'tv' ? entryRoute.tvToken : null;
  const quickJoinRoomCode = entryRoute.type === 'player' ? entryRoute.roomCode : null;

  // Receive the scoped TV credential without putting it in the URL.
  useEffect(() => {
    if (!tvRoomCode) return undefined;
    return listenForTVAuthorization(window, tvRoomCode, setTvCapability);
  }, [tvRoomCode]);

  useEffect(() => {
    if (!tvRoomCode || tvCapability || tvRevoked.current) return undefined;

    const normalizedRoomCode = tvRoomCode.toUpperCase();
    const storageKey = `bingo-tv-session:${normalizedRoomCode}`;
    const hasStoredSession = Boolean(sessionStorage.getItem(storageKey));
    if (!isTVAuthorizationToken(tvToken) && !hasStoredSession) return undefined;
    const requestKey = `${normalizedRoomCode}:${tvToken || 'stored-session'}`;
    if (tvAuthorizationRequests.current.has(requestKey)) return undefined;
    tvAuthorizationRequests.current.add(requestKey);
    let renewalTimer;
    let cancelled = false;
    const failAuthorization = (error) => {
      if (cancelled || tvRevoked.current) return;
      if (error.definitive) {
        tvRevoked.current = true;
        sessionStorage.removeItem(storageKey);
        setTvSessionToken(null);
      }
      tvAuthorizationRequests.current.delete(requestKey);
      setTvAuthorizationError(error.definitive
        ? 'La autorización temporal de esta TV expiró o fue revocada. Generá un nuevo enlace desde el organizador.'
        : error.message || 'No se pudo autorizar esta TV');
    };
    const requireSuccess = (response, data, fallback) => {
      if (response.ok) return;
      const error = new Error(data.error || fallback);
      error.definitive = [401, 403, 404].includes(response.status);
      throw error;
    };

    const saveSession = (token, expiresAt) => {
      setTvSessionToken(token);
      sessionStorage.setItem(storageKey, JSON.stringify({ token, expiresAt }));
    };

    const scheduleRenewal = (token, expiresAt) => {
      const delay = Math.max(new Date(expiresAt).getTime() - Date.now() - 30_000, 30_000);
      renewalTimer = window.setTimeout(async () => {
        try {
          const response = await fetch(`${API_URL}/api/rooms/${normalizedRoomCode}/tv-authorization/renew`, {
            method: 'POST',
            headers: { 'x-tv-session-token': token }
          });
          const data = await response.json();
          if (cancelled) return;
          requireSuccess(response, data, 'Sesión de TV no renovable');
          if (!data.expiresAt) throw new Error('Sesión de TV no renovable');
          if (tvRevoked.current) return;
          saveSession(token, data.expiresAt);
          scheduleRenewal(token, data.expiresAt);
        } catch (error) {
          failAuthorization(error);
        }
      }, delay);
    };

    const claimOrRestore = async () => {
      try {
        let token;
        let expiresAt;
        if (isTVAuthorizationToken(tvToken)) {
          const response = await fetch(`${API_URL}/api/rooms/${normalizedRoomCode}/tv-authorization/claim`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: tvToken })
          });
          const data = await response.json();
          if (cancelled || tvRevoked.current) return;
          requireSuccess(response, data, 'El enlace temporal de TV no es válido');
          token = data.tvSessionToken;
          expiresAt = data.expiresAt;
          window.history.replaceState({}, document.title, `/tv/${encodeURIComponent(normalizedRoomCode)}`);
        } else {
          const stored = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
          token = stored?.token;
          expiresAt = stored?.expiresAt;
          if (!isTVAuthorizationToken(token)) throw new Error('Abrí un enlace temporal de TV válido para esta sala');
          const response = await fetch(`${API_URL}/api/rooms/${normalizedRoomCode}/tv-authorization/renew`, {
            method: 'POST',
            headers: { 'x-tv-session-token': token }
          });
          const data = await response.json();
          if (cancelled || tvRevoked.current) return;
          requireSuccess(response, data, 'La sesión temporal de TV expiró o fue revocada');
          expiresAt = data.expiresAt;
        }
        if (tvRevoked.current) return;
        saveSession(token, expiresAt);
        setTvAuthorizationError(null);
        scheduleRenewal(token, expiresAt);
      } catch (error) {
        failAuthorization(error);
      }
    };

    // Defer the initial request so StrictMode's setup/cleanup probe cannot
    // consume a one-use claim before the real effect has started.
    Promise.resolve().then(() => { if (!cancelled) claimOrRestore(); });
    return () => {
      cancelled = true;
      tvAuthorizationRequests.current.delete(requestKey);
      window.clearTimeout(renewalTimer);
    };
  }, [tvRoomCode, tvToken, tvCapability, tvAuthorizationRetry]);

  useEffect(() => {
    if (!socket || !tvRoomCode) return undefined;
    const handleRevoked = () => {
      tvRevoked.current = true;
      sessionStorage.removeItem(`bingo-tv-session:${tvRoomCode.toUpperCase()}`);
      setTvSessionToken(null);
      setTvAuthorizationError('La autorización temporal de esta TV fue revocada. Generá un nuevo enlace desde el organizador.');
    };
    socket.on('tv-authorization-revoked', handleRevoked);
    return () => socket.off('tv-authorization-revoked', handleRevoked);
  }, [socket, tvRoomCode]);

  // Listener global para cierre de sala
  useEffect(() => {
    if (!socket) return;

    const handleRoomClosed = () => {
      // Limpiar localStorage
      localStorage.removeItem('bingo_session');

      // Mostrar notificación
      toast.error('La sala ha sido cerrada por el anfitrión', {
        duration: 5000,
        icon: '🚪'
      });

      // Redirigir a inicio después de 2 segundos
      setTimeout(() => {
        window.location.href = '/';
      }, 2000);
    };

    socket.on('room-closed', handleRoomClosed);

    return () => {
      socket.off('room-closed', handleRoomClosed);
    };
  }, [socket]);

  // Cargar sesión guardada directamente - el socket manejará la reconexión
  useEffect(() => {
    const loadSavedSession = async () => {
      try {
        // TV never reads a player's saved session. For QR entry, restore only
        // an already authenticated guest of this exact room, otherwise join anew.
        if (tvRoomCode) {
          setIsReconnecting(false);
          return;
        }

        const savedSession = localStorage.getItem(STORAGE_KEY);
        if (quickJoinRoomCode) {
          let candidate;
          try { candidate = JSON.parse(savedSession || 'null'); } catch { candidate = null; }
          if (!canRestorePlayerEntrySession(quickJoinRoomCode, candidate)) {
            setIsReconnecting(false);
            return;
          }
        }
        if (!savedSession) {
          setIsReconnecting(false);
          return;
        }

        const session = JSON.parse(savedSession);

        // Verificar que la sesión tenga los datos necesarios
        if (!session.roomCode || !session.playerId) {
          localStorage.removeItem(STORAGE_KEY);
          setIsReconnecting(false);
          return;
        }
        if (!session.isHost && typeof session.playerCapability !== 'string') {
          localStorage.removeItem(STORAGE_KEY);
          setIsReconnecting(false);
          toast.error('Esta sesión es anterior y ya no es válida. Volvé a unirte a la sala.');
          return;
        }

        console.log('📱 Loading saved session - socket will handle reconnection');

        // Verificar si tenemos un cartón guardado COMPLETO (con matrix)
        let hasCard = Boolean(session.bingoCard?.matrix && session.cardNumber);
        const hadCompleteCard = hasCard;

        // Si tiene cardNumber pero NO tiene bingoCard.matrix, intentar recuperar del backend
        if (session.cardNumber && !session.bingoCard?.matrix && !session.isHost) {
          console.warn('⚠️ Incomplete session: has cardNumber but no bingoCard.matrix, recovering from backend...');
          try {
            // Intentar obtener el jugador del backend para recuperar el cartón
            const playerResponse = await fetch(`${API_URL}/api/players/${session.playerId}`, {
              headers: { 'x-player-capability': session.playerCapability }
            });
            if (playerResponse.ok) {
              const playerData = await playerResponse.json();
              if (playerData.player?.bingoCard?.matrix) {
                console.log('✅ Card recovered from backend');
                session.bingoCard = {
                  ...playerData.player.bingoCard,
                  markedCells: session.bingoCard?.markedCells ?? playerData.player.bingoCard.markedCells
                };
                session.cardNumber = playerData.player.cardNumber;
                hasCard = Boolean(session.bingoCard?.matrix && session.cardNumber);
                // Actualizar localStorage con los datos recuperados
                localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
              } else {
                throw new Error('El servidor no devolvió el cartón');
              }
            } else if ([401, 403, 404].includes(playerResponse.status)) {
              localStorage.removeItem(STORAGE_KEY);
              setIsReconnecting(false);
              toast.error('La sesión ya no es válida. Volvé a unirte a la sala.');
              return;
            } else {
              throw new Error('No se pudo recuperar el cartón');
            }
          } catch (err) {
            console.error('Error recovering card:', err);
            setRecoveryError(true);
            setIsReconnecting(false);
            return;
          }
        }

        // A complete local card can be displayed offline, but an explicit
        // authorization rejection must not silently restore a revoked guest.
        if (hadCompleteCard && !session.isHost) {
          try {
            const response = await fetch(`${API_URL}/api/players/${session.playerId}`, {
              headers: { 'x-player-capability': session.playerCapability }
            });
            if ([401, 403, 404].includes(response.status)) {
              localStorage.removeItem(STORAGE_KEY);
              setIsReconnecting(false);
              toast.error('La sesión ya no es válida. Volvé a unirte a la sala.');
              return;
            }
          } catch (err) {
            console.error('Error verifying player session:', err);
          }
        }

        // Siempre refrescar la sala para recibir cambios de modalidad y política
        // multimedia también cuando la sesión ya conserva un cartón.
        let roomInfo = null;
        try {
          const roomResponse = await fetch(`${API_URL}/api/rooms/${session.roomCode}`);
          if (roomResponse.ok) {
            const roomDataFromAPI = await roomResponse.json();
            roomInfo = roomDataFromAPI.room;
          }
        } catch (err) {
          console.error('Error fetching room data:', err);
        }

        // Cargar la sesión directamente desde localStorage
        // El socket se encargará de reconectar y sincronizar los datos
        setMode('multi');
        setRoomData({
          roomCode: session.roomCode,
          playerId: session.playerId,
          playerName: session.playerName || 'Jugador',
          isHost: session.isHost || false,
          hostCapability: session.isHost ? session.hostCapability : undefined,
          tvCapability: session.isHost ? session.tvCapability : undefined,
          playerCapability: session.isHost ? undefined : session.playerCapability,
          cardNumber: session.cardNumber || null,
          bingoCard: session.bingoCard || null,
          // Restaurar también el estado del juego
          currentNumber: session.currentNumber || null,
          calledNumbers: session.calledNumbers || [],
          gameState: session.gameState || 'waiting',
          room: roomInfo || session.room || (session.gameMode ? { config: { gameMode: session.gameMode } } : null)
        });

        // Solo marcar como seleccionado si realmente tiene cartón o es host
        if (hasCard || session.isHost) {
          setCardSelected(true);
          setInWaitingRoom(true);
          toast.loading('Reconectando...', { duration: 2000 });
        } else {
          // Si no tiene cartón, ir a selección de cartón
          setCardSelected(false);
          setInWaitingRoom(false);
        }

        setShowLanding(false);
        setIsReconnecting(false);
      } catch (error) {
        console.error('Error loading session:', error);
        localStorage.removeItem(STORAGE_KEY);
        setIsReconnecting(false);
      }
    };

    loadSavedSession();
  }, [tvRoomCode, quickJoinRoomCode, recoveryAttempt]);

  // Guardar sesión cuando cambia roomData
  useEffect(() => {
    if (roomData && mode === 'multi') {
      const session = {
        roomCode: roomData.roomCode,
        playerId: roomData.playerId,
        playerName: roomData.playerName,
        isHost: roomData.isHost,
        hostCapability: roomData.isHost ? roomData.hostCapability : undefined,
        tvCapability: roomData.isHost ? roomData.tvCapability : undefined,
        playerCapability: roomData.isHost ? undefined : roomData.playerCapability,
        cardNumber: roomData.cardNumber,
        bingoCard: roomData.bingoCard,
        // Guardar también el estado del juego para reconexión
        currentNumber: roomData.currentNumber,
        calledNumbers: roomData.calledNumbers,
        gameState: roomData.gameState,
        gameMode: roomData.room?.config?.gameMode,
        room: roomData.room
          ? {
              code: roomData.room.code,
              name: roomData.room.name,
              config: roomData.room.config
            }
          : undefined,
        timestamp: Date.now()
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      console.log('💾 Session saved:', {
        roomCode: session.roomCode,
        playerId: session.playerId,
        isHost: session.isHost
      });
    }
  }, [roomData, mode]);

  const handleStartFromLanding = () => {
    setShowLanding(false);
    setMode('multi');
  };

  const handleModeSelection = (selectedMode) => {
    setMode(selectedMode);
  };

  const handleRoomReady = (data) => {
    setRoomData(data);
    if (data.isHost || (data.cardNumber && data.bingoCard?.matrix?.length)) {
      setCardSelected(true);
      setInWaitingRoom(true);
    } else {
      setCardSelected(false);
    }
  };

  const handleCardSelected = (data) => {
    setRoomData(data);
    setCardSelected(true);
    setInWaitingRoom(true);
  };

  // Función para continuar con la sesión guardada
  const handleContinueSession = () => {
    if (!savedSessionData) return;

    const { restoredRoomData, data } = savedSessionData;

    setMode('multi');
    setRoomData(restoredRoomData);

    if (data.player.cardNumber) {
      setCardSelected(true);
      setInWaitingRoom(true);
    } else if (data.player.isHost) {
      setCardSelected(true);
      setInWaitingRoom(true);
    } else {
      setCardSelected(false);
    }

    setShowReconnectPrompt(false);
    setSavedSessionData(null);
  };

  // Función para empezar una nueva sesión
  const handleNewSession = () => {
    localStorage.removeItem(STORAGE_KEY);
    setShowReconnectPrompt(false);
    setSavedSessionData(null);
    setShowLanding(true);
  };

  const handleLocalExit = () => {
    if (!window.confirm('¿Salir de este dispositivo? Se borrará la sesión local; la sala y el cartón seguirán en el servidor.')) return;
    leaveRoom?.();
    localStorage.removeItem(STORAGE_KEY);
    setRoomData(null);
    setMode(null);
    setCardSelected(false);
    setInWaitingRoom(false);
    setShowLanding(true);
    if (quickJoinRoomCode) window.history.replaceState({}, '', '/');
  };

  if (recoveryError) {
    return <div className="app" role="alert">
      <p>No se pudo recuperar el cartón. La sesión permanece guardada en este dispositivo.</p>
      <button onClick={() => { setRecoveryError(false); setIsReconnecting(true); setRecoveryAttempt(value => value + 1); }}>Reintentar</button>
    </div>;
  }

  // Vista de TV - Pantalla para mostrar en televisor
  // URL de ejemplo: http://192.168.1.39:5173/tv/ABC123
  if (tvRoomCode) {
    return (
      <div className="app">
        <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
        {tvAuthorizationError && !tvRevoked.current && <button onClick={() => { setTvAuthorizationError(null); setTvAuthorizationRetry(value => value + 1); }}>Reintentar autorización</button>}
        <Suspense fallback={<LoadingScreen />}>
          <TVDisplay
            roomCode={tvRoomCode.toUpperCase()}
            tvCapability={tvCapability}
            tvSessionToken={tvSessionToken}
            tvAuthorizationError={tvAuthorizationError}
          />
        </Suspense>
      </div>
    );
  }

  // Quick Join - Acceso directo a sala mediante QR
  // URL de ejemplo: http://192.168.1.39:5173/player/ABC123
  if (quickJoinRoomCode && !roomData && !isReconnecting) {
    const handleQuickJoinComplete = (data) => {
      setRoomData(data);
      setMode('multi');
      setCardSelected(true);
      setInWaitingRoom(true);
      setShowLanding(false);
      // Clear transient query data while retaining the explicit player path.
      window.history.replaceState({}, '', window.location.pathname);
    };

    return (
      <div className="app">
        <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
        <Suspense fallback={<LoadingScreen />}>
          <QuickJoin
            roomCode={quickJoinRoomCode.toUpperCase()}
            onJoinComplete={handleQuickJoinComplete}
          />
        </Suspense>
      </div>
    );
  }

  // Mostrar pantalla de reconexión
  if (isReconnecting) {
    return (
      <div className="app">
        <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
        <div className="reconnecting-screen">
          <div className="reconnecting-container">
            <div className="spinner-large"></div>
            <h2>Reconectando...</h2>
            <p>Recuperando tu sesión</p>
          </div>
        </div>
      </div>
    );
  }

  // Mostrar prompt de confirmación de reconexión
  if (showReconnectPrompt && savedSessionData) {
    const playerName = savedSessionData.restoredRoomData.playerName;
    const roomCode = savedSessionData.restoredRoomData.roomCode;

    return (
      <div className="app">
        <div className="reconnect-prompt-screen">
          <div className="reconnect-prompt-container">
            <h1 className="christmas-title">🎄 Bingo Bailable 🎅</h1>
            <div className="reconnect-content">
              <div className="info-icon">👋</div>
              <h2>¡Bienvenido de nuevo!</h2>
              <p className="session-info">
                Encontramos una sesión activa de <strong>{playerName}</strong> en la sala <strong>{roomCode}</strong>
              </p>
              <p className="session-question">¿Qué te gustaría hacer?</p>

              <div className="reconnect-buttons">
                <button
                  className="reconnect-button continue"
                  onClick={handleContinueSession}
                >
                  <div className="button-icon">✓</div>
                  <div className="button-text">
                    <h3>Continuar Sesión</h3>
                    <p>Volver a {playerName}</p>
                  </div>
                </button>

                <button
                  className="reconnect-button new-session"
                  onClick={handleNewSession}
                >
                  <div className="button-icon">+</div>
                  <div className="button-text">
                    <h3>Nueva Sesión</h3>
                    <p>Jugar como otro jugador</p>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Landing page - professional Christmas-themed welcome screen
  if (showLanding) {
    return (
      <div className="app">
        <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
        <Suspense fallback={<LoadingScreen />}>
          <LandingPage onStartGame={handleStartFromLanding} />
        </Suspense>
      </div>
    );
  }

  // Mode selection screen
  if (!mode) {
    return (
      <div className="app">
        <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
        <div className="mode-selection-screen">
          <div className="mode-selection-container">
            <h1 className="christmas-title">🎄 Bingo Bailable 🎅</h1>
            <p className="subtitle">Selecciona el modo de juego</p>

            <div className="mode-buttons">
              <button
                className="mode-button single-mode"
                onClick={() => handleModeSelection('single')}
              >
                <div className="mode-icon">🎮</div>
                <h2>Un Solo Jugador</h2>
                <p>Juega en modo local sin conexión</p>
              </button>

              <button
                className="mode-button multi-mode"
                onClick={() => handleModeSelection('multi')}
              >
                <div className="mode-icon">🌐</div>
                <h2>Multijugador</h2>
                <p>Crea o únete a una sala online</p>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Multiplayer flow
  if (mode === 'multi') {
    if (!roomData) {
      return (
        <div className="app">
          <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
            <Suspense fallback={<LoadingScreen />}>
            <RoomSetup onRoomReady={handleRoomReady} />
          </Suspense>
        </div>
      );
    }

    // Show card selection before waiting room
    if (!cardSelected) {
      return (
        <div className="app">
          <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
            <Suspense fallback={<LoadingScreen />}>
            <button onClick={handleLocalExit}>Salir de este dispositivo</button>
            <CardSelection roomData={roomData} onCardSelected={handleCardSelected} />
          </Suspense>
        </div>
      );
    }

    if (inWaitingRoom) {
      // Show Organizer Dashboard for host, Player Card for regular players
      if (roomData.isHost) {
        return (
          <div className="app">
            <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
                <Suspense fallback={<LoadingScreen />}>
              <button onClick={handleLocalExit}>Salir de este dispositivo</button>
              <OrganizerDashboard roomData={roomData} onSessionInvalid={handleSessionInvalid} />
            </Suspense>
          </div>
        );
      } else {
        return (
          <div className="app">
            <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
                <Suspense fallback={<LoadingScreen />}>
              <button onClick={handleLocalExit}>Salir de este dispositivo</button>
              <PlayerCardView roomData={roomData} onSessionInvalid={handleSessionInvalid} />
            </Suspense>
          </div>
        );
      }
    }
  }

  // Single player flow (original)
  return (
    <div className="app">
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3000,
          style: {
            background: '#333',
            color: '#fff',
            padding: '16px',
            borderRadius: '8px',
          },
          success: {
            duration: 3000,
            iconTheme: {
              primary: '#10B981',
              secondary: '#fff',
            },
          },
          error: {
            duration: 4000,
            iconTheme: {
              primary: '#EF4444',
              secondary: '#fff',
            },
          },
        }}
      />

      <Suspense fallback={<LoadingScreen />}>
        {gameState === 'registration' && <RegistrationScreen />}

        {(gameState === 'playing' || gameState === 'paused' || gameState === 'finished') && (
          <GameScreen />
        )}
      </Suspense>
    </div>
  );
}

export default App;
