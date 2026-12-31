# Karaoke en la sala de Bingo

El karaoke es una actividad independiente del reto de karaoke existente. El organizador puede iniciarlo mientras la sala espera el comienzo del bingo o cuando la partida haya finalizado. Las solicitudes y la canción actual se guardan en la sala; no se reinician los cartones ni los resultados. La autorización de TV continúa vigente hasta que expire o el organizador la revoque.

## Uso

1. Crea una sala y, antes de empezar el bingo o cuando haya terminado, selecciona **Iniciar Karaoke** en el panel del organizador.
2. Los participantes conectados escriben canción y artista y pulsan **Solicitar canción**. Pueden cancelar sus solicitudes pendientes.
3. El organizador busca el video en YouTube o pega un enlace y pulsa **Elegir enlace**. Tras la verificación, pulsa **Reproducir en TV**.
4. Si el navegador de la TV bloquea la reproducción automática, pulsa el botón de reproducción del propio video. Los anuncios y restricciones los controla YouTube.
5. Al terminar el video, la siguiente persona queda en espera hasta que el organizador la inicie. El panel también permite pausar, continuar, saltar, cambiar el video y ordenar o eliminar solicitudes.
6. **Finalizar Karaoke** vuelve a la pantalla de bingo sin reiniciar la partida. Para jugar un bingo nuevo se utiliza el flujo habitual.

La cola tiene un máximo de dos solicitudes pendientes por participante, 250 solicitudes por sala y una espera mínima de diez segundos entre solicitudes. El sistema no permite solicitudes repetidas pendientes de la misma persona.

## Clave de YouTube

La búsqueda y la verificación de los enlaces requieren configurar una clave de YouTube Data API v3 **en el backend**. La clave no debe enviarse por chat ni agregarse al código o a Git:

1. En Google Cloud, activa YouTube Data API v3 en el proyecto que vayas a utilizar.
2. Crea y restringe una clave de servidor para esa API.
3. Configura la variable `YOUTUBE_DATA_API_KEY` en el archivo privado `backend/.env` o en el entorno privado del proceso del backend. No la pongas en una variable `VITE_`.
4. Reinicia el backend local para que lea la nueva configuración.

Incluso al pegar un enlace, el backend necesita la API para verificar que el video está disponible para inserción y consultar su clasificación para niños. El reproductor rechaza los videos clasificados para niños o con clasificación no verificable; para admitirlos haría falta resolver sus requisitos específicos de privacidad. Si no hay clave o se agota la cuota, se muestra un aviso y el video no se inserta.

El propietario del video o YouTube pueden restringir su reproducción por dispositivo, región, edad u otros motivos; la verificación inicial no garantiza que vaya a funcionar en todos los televisores. Si falla, el organizador puede elegir otro video. Se requiere Internet en la TV y en el servidor. Las políticas de autoplay del navegador pueden exigir interacción directa en la TV.

Documentación oficial:
- https://developers.google.com/youtube/data/reference/rest/v3/search/list
- https://developers.google.com/youtube/data/guides/made_for_kids_status
- https://developers.google.com/youtube/iframe_api_reference
- https://developers.google.com/youtube/terms/developer-policies

No se descargan videos ni se extrae audio.
