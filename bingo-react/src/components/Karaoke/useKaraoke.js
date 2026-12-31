import { useCallback, useEffect, useState } from 'react';

export default function useKaraoke(socket, roomCode, hostCapability) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!socket || !roomCode) return;
    const receive = next => setState(previous =>
      !previous || next.revision >= previous.revision ? next : previous
    );
    // The room join (including reconnect) delivers the authoritative snapshot.
    socket.on('karaoke-state', receive);
    return () => socket.off('karaoke-state', receive);
  }, [socket, roomCode, hostCapability]);

  const send = useCallback((event, payload) => new Promise(resolve => {
    if (!socket?.connected) {
      setError('Sin conexión. Espera a que se restablezca.');
      resolve(null);
      return;
    }
    socket.timeout(10000).emit(event, { roomCode, hostCapability, ...payload }, (err, response) => {
      if (err || !response?.success) {
        setError(response?.error || 'No se recibió respuesta. Inténtalo de nuevo.');
        resolve(null);
      } else {
        setError('');
        if (response.state) setState(previous =>
          !previous || response.state.revision >= previous.revision ? response.state : previous
        );
        resolve(response);
      }
    });
  }), [socket, roomCode, hostCapability]);
  return { state, error, action: action => send('karaoke-action', { action }),
    search: query => send('karaoke-search', { query }) };
}
