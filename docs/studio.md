# Estudio de video

Flyers, PDFs con diseño, presentaciones y páginas están en `docs/design.md`.

Genera y edita videos a partir de un pedido en lenguaje natural. Vive en `apps/server/src/studio`, el motor de escenas en `packages/video/src/studio` y corre en el contenedor `video` (mismo worker que los videos narrados y las ediciones).

## Composición que se acomoda sola (`board`)

Desde 2027-01-01 (decisión del dueño) una escena se arma casi siempre con una capa `board`: un árbol de cajas con textos, fotos, números, pantallas y dibujos libres que se alinean y se achican solos hasta entrar en la zona visible, en vertical, horizontal o cuadrado. El contrato está en `packages/contracts/src/studio-board.ts` y el motor en `packages/video/src/studio/board.tsx`. Es una capa más: convive con las que se dibujan por coordenadas, que siguen igual, y los videos anteriores se dibujan como siempre.

- **Por qué:** calcular coordenadas a mano era la causa de la mayoría de los textos cortados, encimados o chicos, y de casi todas las correcciones.
- **Momentos:** algo entra, sale o se mueve con una palabra de la voz («turno», «turno#2», «turno+300»). Se resuelve al dibujar (`board-time.ts`), así que si se cambia la voz el movimiento la sigue; si la palabra desaparece, se ata a la que ocupa su lugar.
- **Edición por partes:** cada parte tiene un id. Un texto se edita a mano por su dirección (`board.p3`, `layer-texts.ts`), también los de una pantalla, y con palabras mediante `part`, `part-add` y `part-remove`. Lo demás queda idéntico y las otras escenas se reutilizan.
- **Control sobre el cuadro real:** al dibujar, el motor mide dos cuadros de cada escena (`auditFrame`): textos que se salen, se pisan, no entran o no se leen en un celular, y lo importante demasiado chico. Queda guardado junto a la escena y entra en la misma corrección que la mirada de la IA.

## Flujo

1. `studio_create` guarda el pedido (formato, duración, voz, subtítulos, música, adjuntos). El worker lo toma y un modelo escribe un **plan JSON declarativo** (guion + línea de tiempo: escenas, capas, cámara, transiciones, texto, narración, audio). El modelo nunca escribe código: usa un vocabulario cerrado, así lo que se ejecuta está aislado por construcción (sin secretos, sin archivos, con límites de tiempo y recursos del contenedor).
2. El plan se valida antes de renderizar (`planIssues`: tamaños legibles en celular, contraste, bordes, narración que no entra, adjuntos que existen). Con `reviewFirst` el video queda en borrador hasta `studio_approve`.
3. Voz: ElevenLabs (tiempos exactos de palabra), natural o con el efecto de JARVIS. Desde 2026-12-30 (pedido del dueño: los reels sonaban flojos) el estudio usa ajustes expresivos y graba **todo el guion en una sola toma** (`Narrator.narrateScript`) para que el tono y el ritmo corran de punta a punta; después corta la toma en un tramo por escena en los silencios, ajustado a sus palabras. Si la toma no coincide con el guion, graba escena por escena. Sin ElevenLabs configurado el video sale sin narración y se avisa; si falla en medio de un video (por ejemplo sin créditos), esa versión falla con el motivo. Si una escena queda corta para su narración se alarga y se avisa.
4. Cada escena se renderiza sola a un MP4 mudo. Su clave es un hash de la escena, el formato, la paleta, las fuentes, los subtítulos y los archivos usados: la misma clave se reutiliza. Por eso un cambio («cambiá el cierre») solo vuelve a renderizar lo que cambió y el inicio queda idéntico (se verifica cuadro por cuadro).
5. Se concatena, se mezcla el sonido (voz, música real y efectos sintetizados por código, con ducking y limitador) y se exporta MP4 H.264 + AAC con `faststart`. Control de calidad: compatibilidad iPhone, resolución, fluidez, duración, cuadros negros, saturación, sonido y legibilidad.
6. Se guarda en Creaciones (transferencias), se avisa en el chat y aparece en Proyectos. Cada cambio es una versión nueva; las anteriores se conservan.

## Motores

- 2D: Remotion (texto cinético, formas, trazos, diagramas, fotos y clips propios).
- 3D: rasterizador propio sobre canvas (`Product3d.tsx`) con auriculares procedurales, texturas, órbita de cámara, sombra y reflejo. Se eligió porque no se pudo sumar three.js al lockfile.
- Video generado por IA (cámara real): no está en el estudio; sigue en `ai_video_create`, que cuesta créditos y pide autorización con la estimación.
- Modelo que interpreta: Claude por el `ProviderRouter` (rol `planner`, `STUDIO_MODEL` para cambiarlo). Astra no existe en este servidor.

## Música real y sincronía (2026-12-30)

Pedido del dueño: la música sintetizada por código sonaba genérica. Ahora `audio.music` lleva `query` (el título de una canción del catálogo, o palabras que la describan) y `free` (por defecto true).

- **Catálogo con licencia** (decisión del dueño, 2027-01-01): `studio/music-catalog-data.ts` tiene canciones que sus autores pusieron en el dominio público (CC0), con autor, página, ánimo, energía, tempo y la huella (`sha256`) del archivo revisado. El planificador y el corrector ven la lista y eligen por título; con palabras sueltas, `rankTracks` elige por ánimo, estilo y tempo. El archivo se baja una vez de su fuente a `studio/music/catalog/<id>`; si no es el revisado, no suena y se prueba la siguiente. El plan queda con el título elegido, y los últimos seis videos se avisan al planificador para no repetir.
- **Cómo se eligió:** solo autores que publican su propia obra como CC0 y sitios que no prohíben bajarla con programas (quedaron afuera Mixkit, Free Music Archive y las marcas CC0 puestas por terceros). Se midió el pulso de cada una y un clasificador de audio (CLAP) puso género y ánimo y descartó las cantadas y las que suenan a videojuego.
- **Gusto del equipo** (`studio/song-tastes.ts`, `studio/music/tastes.json`): en Ovante cada canción se marca como favorita (se elige primero si va con el tono) o «no usar» (no vuelve a sonar en un video nuevo; el que ya la tenía la conserva).
- **YouTube** (`studio/music-youtube.ts`, yt-dlp por el túnel WARP) queda solo para una canción que alguien pidió por su nombre (`free` false); la nota del video avisa que puede tener derechos y no va en publicidad. Un video anterior al catálogo conserva su pista mientras nadie la cambie.
- `GET /api/external/studio/music` da la lista y `GET /api/external/studio/music/:id` el audio, para elegir y escuchar desde Ovante.
- `studio/beats.ts` lee el pulso de la pista (flujo espectral, autocorrelación, fase con los graves, primer tiempo del compás) y elige el tramo más fuerte que empieza en un compás. `studio/music.ts` guarda cada pista con su análisis (`studio/music/<hash>`), la acelera o frena hasta un 6 % hacia el `bpm` del plan y corta el tramo a 48 kHz.
- `snapToBeats` mueve el final de cada escena al golpe más cercano (sin acortar una escena por debajo de lo que dura su voz) y los efectos: un `hit` cae en el golpe, un `whoosh` o un `riser` llegan a su pico en el golpe. El largo total no cambia. Los efectos con `atWord` no se tocan.
- `atWord` (capas y efectos, `studio/anchors.ts`): la capa o el efecto entra cuando se dice esa palabra de la narración, y los tiempos de la capa se corren con ella. Se resuelve después de grabar la voz, antes de renderizar.
- Si ninguna pista se puede bajar o no tiene pulso, suena la música sintetizada de antes y la nota del video lo dice. La clave de ElevenLabs de este servidor no tiene el permiso `music_generation` ni `sound_generation` (probado 2026-12-30): si se habilita, la música generada de ElevenLabs (licencia comercial) puede ser otra fuente.
- Subtítulos (`packages/video/src/studio/caption-lane.ts`): por escena se estima el espacio que ocupan las capas mientras se habla y los subtítulos van a la primera franja libre (fuera del 8 % de arriba y del 18 % de abajo de la interfaz del celular); si no hay ninguna, van sobre una placa del color más oscuro de la marca (`plateColor`). La palabra activa crece un 4 % y se pinta con el acento, o queda blanca si el acento no llega a 4.5 de contraste con el fondo.

- **Ocho estilos de subtítulos** (2027-01-01, `packages/video/src/studio/caption-styles.ts`; nombres y cuándo usar cada uno en `apps/server/src/studio/caption-styles.ts`): publicitario (`bold`), palabra por palabra (`word`), énfasis selectivo (`accent`), educativo (`karaoke`), conversacional (`clean`), editorial, premium y cinematográfico (`cine`). Los elige el planificador por el tono y se cambian desde Ovante. Todos comparten el lugar, los cortes y el control de contraste; sobre una escena cargada, cualquiera va en la placa de la marca.

## Relato continuo, subtítulos fijos y revisión (2026-12-30, segunda vuelta)

- **Voz que corre:** el modelo y la voz por defecto están en «Estándar y autocorrección». Con la toma única, la voz manda en la edición (`takeTiming`): cada escena con narración empieza 110 ms antes de su primera palabra y dura hasta la primera palabra de la siguiente, así que no queda aire entre escenas. El planificador escribe la narración como un solo relato encadenado.
- **Subtítulos:** van en una franja fija (vertical y 0.16 a 0.24 desde 2027-01-01, antes 0.72 a 0.83; horizontal 0.82 a 0.92) y el plan no puede poner capas encima mientras se habla: `bandConflicts` devuelve el plan al planificador (dos intentos) y la revisión de calidad agrega el chequeo «subtítulos sin tapar nada», que falla si una escena hablada se queda sin franja libre. La revisión visual por cuadros también mira los subtítulos.
- **Efectos de sonido:** se mezclan al 42 % de su ganancia (los de transición, nunca por encima de la voz) y el planificador los usa escasos y suaves.
- **Imágenes de internet** (`studio/web-images.ts`): si el pedido habla de una imagen, un PNG, una foto o un dibujo, el modelo decide qué buscar y si conviene una foto o un recorte. Las **fotos reales** (2027-01-01) se buscan primero entre las de Unsplash que guarda Wikimedia Commons (profesionales, sin clave ni cupo diario); si faltan, en Openverse (unas 10 búsquedas por día sin registrarse) y por último en el resto de Commons. Solo CC0 y dominio público, nunca las que tienen por sujeto a una persona. Se guardan hasta tres por búsqueda para que quien arma el video las mire y elija; los recortes salen de Commons, y si no aparece ninguna el video se dibuja y lo avisa en las notas. Se guardan como adjunto `web-…` y el video avisa el crédito en las notas. No se buscan personas reales ni logos.
- **Revisión desde Ovante:** `GET /api/external/studio/:id/plan` muestra escenas, narración, música y notas del video terminado, y `POST /api/external/studio/:id/revise` (`instruction`, `keepScenes`) hace una versión nueva sin rehacer lo que no cambia.

## Calidad medida (2026-12-31)

Salió de auditar los 26 videos hechos hasta ese día.

- **Corte de los subtítulos** (`captions.ts`): un final de oración o una pausa siempre cierra el grupo; dentro de la frase se elige el reparto completo de menor costo, que evita dejar colgado un artículo, una preposición o un conector, una palabra sola o un grupo muy breve. Hasta 4 palabras y 21 caracteres en vertical, 6 y 34 en horizontal. Con 213 tomas reales, los grupos que terminan en un artículo o un conector pasaron del 37 % al 2 %. La velocidad de lectura no cambia: depende del ritmo de la voz.
- **Frases que siguen en otra escena:** una narración que termina en coma va a la voz con su coma. Antes se le agregaba un punto (`,.`), que frenaba el relato en medio de la frase y se veía en los subtítulos.
- **Master** (`masterMix`): la mezcla se lleva a −14 LUFS con un limitador, y el archivo final (ya en AAC) se mide con EBU R128. Los chequeos exigen un pico real de hasta −1 dBTP y no más de 2 LU de diferencia con el objetivo. Antes salían entre −15 y −24 LUFS.

## Estándar y autocorrección (2026-12-31)

Decisiones del dueño: Julieta con Eleven v4 para todos los videos, un estándar alto de voz, diseño y estética que el estudio aplica solo, y que se corrija hasta pasar su propia revisión sin que nadie se meta.

- **Un solo estándar** (`standard.ts`): lo leen quien escribe el plan, quien lo critica y quien juzga el video terminado. Para subir la vara se cambia ahí.
- **Control antes de grabar:** lo que `planIssues` encuentra en un plan nuevo se arregla con retoques puntuales (`checked` en `studio-pipeline.ts`), no reescribiendo el plan. Solo un plan que no se puede dibujar vuelve entero al modelo. Desde 2027-01-01 ya no hay un director creativo que lo critique antes: sumaba minutos y casi siempre pedía el plan de nuevo.
- **Voz:** `eleven_v4` con `eleven_v3` de respaldo, y Julieta por defecto (`STUDIO_NATURAL_VOICE`; `STUDIO_VOICE_ID` y `STUDIO_VOICE_MODEL` la cambian). El plan elige un perfil (`audio.profile`, diez) y, en pocas escenas, una intención (`narration.tone`). `voice-direction.ts` los convierte en indicaciones entre corchetes que solo reciben v3 y v4.
- **Lo que se dice y lo que se lee van separados** (`videos/speech-line.ts`): indicaciones y pronunciaciones viajan a la voz, y los tiempos vuelven a las palabras bien escritas. Nunca aparecen en subtítulos ni en pantalla.
- **Diccionario** (`studio_pronunciations`, migración 058): una palabra y cómo se dice, para todos o para un cliente, que pisa a la general. Admite escribirla como suena o el alfabeto fonético entre barras (solo v4). Rutas `GET`, `PUT` y `DELETE /api/external/pronunciations`. Cambiarlo no regraba videos hechos.
- **Lo que nadie medía** (auditoría del 2026-12-31): `emptyStretches` ve los instantes con el fondo vacío entre escenas (se corrige desde 0,5 s y es grave desde 0,9 s); `hearVideo` escucha el **video terminado**, con cortes, música y efectos, y no solo la voz limpia; `outsideSafeArea` marca los textos bajo la interfaz de la red contando la cámara; y el director de arte recibe la tapa (0,4 s), que antes nunca veía.
- **La voz no se corta:** `startsOrEndsCut` mide los bordes de cada frase; en cinco videos del 2026-12-31, 18 de 35 empezaban o terminaban en medio de un sonido. Un transcriptor no lo nota: entiende la palabra igual.
- **Lo que tiene un solo arreglo lo hace el código, no el modelo:** `tightened` acorta las pausas largas y el cierre que se queda sin nada que decir. Antes una regla pedía el cierre quieto y otra lo rechazaba por quieto, y el video agotaba sus vueltas.
- **El puntaje se cuenta, no se opina** (2027-01-01): el revisor contesta 22 preguntas de sí, casi o no (`QUESTIONS` en `standard.ts`) y la nota sale de las respuestas. Quien escribe y quien corrige leen las mismas preguntas. Medido en cinco videos, los separa de 50 a 91 puntos contra 61 a 75 de la nota a ojo. La nota sirve para decidir si vale la pena corregir; lo que frena un video son solo los problemas graves.
- **Una edición a mano no toca lo que nadie pidió:** si solo cambia la voz o la música, las imágenes no se juzgan ni se retocan. En una versión rehecha por el estudio, en cambio, el corrector puede cambiar también la voz y los tiempos de lo que falla.
- **Siempre pasa algo:** ninguna escena pasa más de 5 s sin que algo entre, cambie o se mueva; un acercamiento lento sobre una imagen quieta no cuenta (la primera pantalla de un video aprobado pasó 9 s así).
- **Las demos tienen textos fijos:** si el pedido prohíbe lo que una demo muestra (precios, plazos, horarios), el plan lo avisa y esa pantalla se dibuja. Si una corrección toca de paso una escena que ya está bien, se saca ese cambio y se conserva el resto.
- **Dos controles nunca usan cuentas distintas:** `tightened` y `silentGaps` miden igual, y una prueba comprueba que lo acortado siga aprobando después de llevar los cortes al pulso de la música.
- **La voz corre seguida** (2026-12-31): la toma se corta en el silencio real del sonido (`quietSpans`), no en los tiempos que informa ElevenLabs, que caían sobre la voz en 22 de 134 pausas medidas. `silentGaps` marca grave un hueco de más de 1,5 s entre dos frases, y el plan calcula 17 caracteres por segundo (medido con Julieta en v4) y hasta 1 s de `holdMs`.
- **La voz dice el guion** (`speech-check.ts`): la narración se transcribe y se compara. Con menos de 88 % de parecido se graba otra toma, hasta 4, y queda la mejor. Detecta palabras perdidas o cambiadas, **no** un acento mal puesto.
- **Revisión y corrección** (`reviewLoop`): mide el archivo, el plan y la voz, y el director de arte puntúa hasta 8 criterios sobre cuadros reales. Pasa con 75 puntos o más y ningún problema grave. Si no pasa, se retoca y se vuelve a mirar, siempre desde la mejor versión de cada escena.
- **Retoques** (`retouch.ts`): la corrección no reescribe el plan. El modelo devuelve cambios puntuales (`set`, `shift`, `add`, `remove`, `capture`, y `part`, `part-add`, `part-remove` para una sola parte de una composición) sobre las escenas que fallan y el código los aplica; lo que no nombran queda idéntico. Cada tanda se valida como un plan nuevo y vuelve con el motivo si rompe algo. Una escena se rediseña (`redesign`) solo si el primer retoque no la mejoró, y de a una.
- **Un retoque no regraba ni mueve lo demás:** la voz, los tiempos y los cortes salen de la versión anterior (`Source`). Solo se graba la frase que cambió, y los cortes vuelven a buscar el pulso solo si cambió un largo.
- **El revisor se acuerda** (`settledVerdict`): recibe lo que dijo en la vuelta anterior y qué escenas cambiaron. Lo que no cambió conserva sus observaciones, y un problema grave que recién ahora se ve cuenta igual. Antes el puntaje subía y bajaba con los mismos cuadros.
- **Duración y lectura:** la voz marca los cortes, así que una escena narrada dura su frase más `narration.holdMs` (aire después de la frase). El plan se estima a 17 caracteres por segundo y vuelve al planificador si no llega a lo pedido o si una pantalla pasa en menos de 1,8 s. Con la voz ya grabada, si falta más de un 5 %, `airToReach` reparte el faltante después de las oraciones completas (hasta 0,6 s cada una). El chequeo «duración pedida» mide el resultado, va al corrector si se aparta más de 20 % y es grave si pasa de 30 %.
- **Qué ve el revisor:** los cuadros, el guion y el pedido completo, así no toma por inventado lo que el cliente pidió. Los subtítulos por partes, la franja de los botones de la red y las transiciones no son problemas.
- **Qué toca cada corrección:** las escenas con un problema grave o, si no hay graves, las tres con más para mejorar. Después de cada vuelta queda la mejor versión de cada escena, así un intento solo puede sumar, y el siguiente sabe qué retoques ya se probaron.
- **Pantallas de celular:** un zoom mayor que 1,1 adentro de un celular corta los textos de los costados; el plan se devuelve y se pide agrandar el dispositivo.
- **Quien corrige también ve:** recibe los cuadros de las escenas que tiene que arreglar, no solo la descripción del problema.
- **Sin cupo de la IA:** el video espera donde está («Esperando cupo de la IA: sigue solo», hasta 20 horas) y sigue; nunca se rehace ni se aprueba con menos por falta de cupo.
- **Lo que el revisor ve tarde también cuenta** (2027-01-01): un error grave descubierto en una escena que nadie tocó se suma a lo que ya se sabía de ella (`hindsight`). Antes se perdía y el corrector daba vueltas sobre otra cosa.
- **Un detalle nunca tira un video** (2027-01-01): las notas del plan se recortan en el contrato, también las que agrega el servidor; un guion inválido vuelve a la cola y se escribe de nuevo (hasta tres vueltas); si una aplicación no se puede grabar después de dos intentos, esa pantalla se dibuja. La razón técnica queda en el registro y nunca se muestra.
- **Silencio:** si la voz calla más del 40 % del video, el plan vuelve al guionista para que cuente algo más en vez de estirar pausas; el cierre nunca recibe aire de relleno.
- **La misma mesa para todos:** quien escribe el video, quien lo corrige y quien lo revisa reciben la marca, los archivos adjuntos **con su imagen** (los nombres engañan: `simbolo-crema.png` es el logo oscuro sobre crema) y, los dos primeros, también las aplicaciones y el mismo oficio (`CRAFT` en `planner.ts`). Quien corrige puede tocar todo lo que podía quien creó, con el rediseño como último recurso (`materials.ts`).
- **Tramos congelados:** más de 4 s sin ningún movimiento es una falla grave de esa escena (`frozenStretches`); los cuadros sueltos no lo muestran.
- **El movimiento no se ve en fotos** (2027-01-01): un reel se rechazó 19 veces porque «el pedido no viaja», y viajaba entre dos cuadros. `reviewMoments` suma una foto a mitad de camino cuando algo cruza la pantalla, y cada imagen llega con lo que viajó, entró o salió desde la anterior. Lo leen quien revisa, quien verifica y quien corrige.
- **Ninguna foto en el borde de un subtítulo** (2027-01-02): otro reel se frenó con 84 puntos porque la foto caía en el instante en que el subtítulo se iba. Se toma lejos del cambio y, si no se puede, no se afirma qué subtítulo va.
- **Un número pasado de límite no tira el plan** (`parseFitting`): se lleva al valor permitido más cercano. Lo que cambiaría un texto que la gente lee se sigue devolviendo para corregir.
- **Lo que no revisa:** mira cuadros quietos, así que el ritmo del movimiento, la música y la acentuación de la voz los confirma una persona.
- **Qué cuadros mira:** al menos uno por escena, tomado cuando ya terminó de armarse (`review-frames.ts`) y no en plena entrada.
- **Choques:** antes de grabar se estima el lugar de cada texto (`collisions.ts`) y vuelve al planificador todo texto que pisa a otro, queda tapado en parte o se sale de su caja. Los subtítulos sin placa van oscuros sobre fondo claro y claros sobre fondo oscuro.
- **Guion dado:** si el pedido trae las frases, se respetan. Con voz hay subtítulos salvo que se pida lo contrario.
- **Clientes:** un pedido con `client` no lleva la marca de Ovante.
- **Despliegues:** al recibir la señal de apagado, el contenedor devuelve a la cola lo que estaba haciendo, sin gastar un intento.
- **Una mirada, comprobada** (2027-01-01, decisión del dueño): cada revisión es una sola mirada de la IA a todo el video (`reviewChecked`). Un problema grave se comprueba contra los cuadros antes de frenar el video, y cada cuadro llega con el subtítulo que corresponde en ese instante, con al menos uno tomado mientras se habla.
- **Límite:** una mirada y hasta dos correcciones (o 40 minutos). Siempre se queda la mejor versión. Si le queda un problema grave, sale marcada **para revisar** (`held`) y no como lista; lo que es de gusto no la frena y queda anotado; lo mismo si el modelo que mira no responde después de varias esperas. En Ovante aparece `status: "review"`, con `quality` (`score`, `problems`), y `POST /api/external/studio/:id/approve` la libera. En el chat, el botón «Aprobar igual» o `studio_approve`.
- **Ediciones directas:** se juzgan solo las escenas editadas y solo las frena un problema grave. La corrección cambia cómo se ven esas escenas, nunca lo que dice la voz, las duraciones ni el resto.
- **Regrabar una frase:** la edición `voice` graba otra toma de esa escena junto con las vecinas, para mantener el tono, y usa solo su parte. Una voz de otro modelo nunca se mezcla: si el video es anterior a v4, tocar una frase regraba todo.
- **Contraste:** se compara el texto con la forma que tiene detrás, no con el fondo de la escena; sobre una foto o un dispositivo lo decide el director de arte.
- **Música:** los temas tranquilos solo se eligen si el pedido es tranquilo.

## Edición directa de un video terminado (2026-12-31)

Pedido del dueño: cambiar una parte de un reel (un texto, una frase, la música) sin rehacer todo. Antes, retocar era volver a mandar el pedido entero y el modelo escribía otro plan, con otra voz y otro ritmo.

- `GET /api/external/studio/:id/plan` ahora devuelve cada escena con su inicio (`startMs`), su narración y sus textos en pantalla (`texts`: capa y texto), más la voz, la música y los subtítulos del plan.
- `POST /api/external/studio/:id/edit` (`edits`, hasta 20) cambia el plan del último video terminado **sin pasar por el modelo**: `text` (un texto de una capa), `narration` (la frase de una escena; vacía la quita), `music` (pista, tipo, volumen), `captions` (prender, apagar, estilo, posición) y `remove` (sacar una escena). `studio/edits.ts` aplica los cambios, vuelve a validar el plan (`planIssues`) y responde 422 con el motivo si no se puede dibujar. Crea una versión nueva con `instruction` que empieza con «Edición directa» (`DIRECT_EDIT`) y `keep` con las escenas que no cambian; la anterior se conserva.
- **Qué reutiliza una versión nueva** (`revisionSource`): la voz, los tiempos, las grabaciones y las escenas de la anterior. La revisión solo mira lo que cambió, y el control del inicio compara contra el video entregado.
- **Cambio pedido con palabras** (`POST /api/external/studio/:id/revise`): se resuelve con retoques (`retouch.ts`) sobre lo que hay, viendo los cuadros del video. Puede cambiar una frase, la música, los subtítulos, rediseñar, sacar o agregar una escena. El plan se escribe de nuevo solo si el corrector dice que no hay otra forma (`replan`) o si falla.
- **Toda la voz de nuevo:** `voice` sin `scene` graba otra toma completa, con otra voz (`voiceId`) u otro perfil si se piden. Los cortes siguen a la toma nueva.
- **Cambiar la música no mueve los cortes:** las escenas quedan iguales. La pista nueva se busca al mismo pulso; si difiere, los cortes pueden no caer justo en sus golpes.
- La voz de cada escena se guarda (`voice-<escena>.wav` y `.json` en la carpeta de la versión). En una edición, la escena cuya narración no cambió reutiliza esa grabación tal cual (mismos tiempos de palabra, misma duración), así que su clave de render no cambia y no se vuelve a dibujar. Solo la escena con la frase nueva se graba aparte, con sus vecinas de contexto, y se avisa en las notas; si el video es anterior a esta función y no tiene esos archivos, se vuelve a grabar la toma entera.
- Si en una edición falla la grabación de una aplicación, el pipeline reintenta como siempre y ahí sí consulta al planificador para corregir los pasos de esa captura. `POST …/revise` rechaza instrucciones que empiecen con «Edición directa» para que nadie se haga pasar por una edición.
- Las grabaciones de aplicaciones se reutilizan aunque cambie el día (la clave de una URL incluye la fecha), y la música se reutiliza por su búsqueda. Un cambio de texto vuelve a dibujar solo esa escena y arma el MP4 en segundos. Cambiar la pista de música mueve los cortes y dibuja todo de nuevo.
- Las fotos y logos subidos desde Ovante se borran a los 14 días: una edición posterior falla con el motivo si una capa los necesita.

- **Otro estilo de subtítulos u otra canción no habilita retoques:** la imagen queda idéntica (`samePicture`), comprobado en producción comparando las escenas de las dos versiones.
- En el editor de Ovante se ven las **guías de cada red** sobre el video y, desde Creaciones, se **comparan dos versiones** lado a lado y al mismo tiempo.

Guion y ejemplos (misma fecha): el planificador recibe reglas de guion (una idea, un público, una acción; situaciones concretas en vez de frases que sirven para cualquier empresa; primer segundo reconocible), de voz (oraciones de largo variado, números dichos como se hablan) y de ejemplos (negocios verosímiles del rubro del cliente, con nombres creíbles; nunca la propia marca como ejemplo ni «Demo»/«Ejemplo» en grande). `ovante-brand.ts` agrega el mismo criterio a los datos de Ovante.

## Qué tapa cada red (2027-01-01)

Márgenes que hay que dejar libres en un anuncio vertical de 1080 × 1920, en píxeles. Ovante los dibuja en el editor (`SAFE_ZONES`).

| Red | Arriba | Abajo | Izquierda | Derecha | Fuente |
|---|---|---|---|---|---|
| YouTube | 288 | 672 | 48 | 192 | [Guía universal de Google](https://services.google.com/fh/files/misc/universalsafezones-youtube.pdf) |
| TikTok | 240 | 660 | 120 | 120, y 300 en los 1080 de abajo (botones) | Plantilla oficial de [TikTok](https://ads.tiktok.com/help/article/video-ads-specifications?lang=en), de 720 × 1280, llevada a 1080 |
| Instagram | 269 | 672 | 65 | 65 | 14 %, 35 % y 6 % de Meta, citados por [Sirency](https://www.sirency.com/blog/instagram-reels-safe-zone); no se leyó la página de Meta |

Son medidas de anuncios. Instagram no publica una para reels comunes.

**Regla del dueño (2027-01-01): todo reel es un posible anuncio.** Todo video vertical nuevo lleva los subtítulos arriba (`CAPTION_BAND.ad`, y 0,16 a 0,24), a modo de título; el elemento principal arranca en 0,26, y lo que hay que leer va entre 0,15 y 0,65 de la altura y 0,1 y 0,9 del ancho (`AD_SAFE`). Lo fija el código (`forAds` en `planner.ts`), no el modelo, y lo leen igual quien escribe, quien corrige y quien revisa. Abajo sigue el mismo elemento o queda el fondo limpio: una franja de relleno de otro color se devuelve para corregir (`fillerBands`; la regla anterior, que pedía no dejar liso el tercio de abajo, las provocaba). El margen derecho de YouTube (0,82) y la columna de botones de TikTok se piden, pero no frenan un video. Los videos anteriores (`position: "bottom"`) conservan su disposición al editarlos.

## Costo medido (2027-01-01)

De los 42 videos hechos desde el 2026-12-31 (25 nuevos y 17 ediciones):

- **Tiempo:** 15 minutos la mitad de los nuevos, 82 el más lento; 6 minutos la mitad de las ediciones. Van de a uno.
- **Voz:** hasta 552 caracteres por reel. El plan Starter de ElevenLabs trae 30.000 créditos por mes; a un crédito por carácter alcanza para unos 55 reels nuevos. Cambiar textos, música o subtítulos no gasta voz.
- **Guion, revisión y correcciones:** con los planes de Claude ya contratados. `costUsd` es una estimación a precio de API, no un cobro.
- **Música:** nada. **Archivo:** unos 4 MB por video.

## Marca

`studio_brand` guarda logo, colores, tipografías, tono, datos confirmados y ejemplos aprobados. Sin perfil se usa un estilo provisorio y el estudio no inventa datos del proyecto.

## Anuncios comerciales: dispositivos, aplicaciones grabadas y revisión visual

Desde 2026-12-22 (pedido del dueño) el estudio hace reels y anuncios de producto con la aplicación funcionando dentro de un celular o una computadora. Todo corre en el contenedor `video`, de a un video por vez (1,5 CPU, 2 GB); un anuncio de 25 s tardó 3 min 25 s en una máquina de 1 CPU, sin costo salvo la voz.

- **Capa `device`** (`packages/video/src/studio/devices.tsx`, `device-frames.ts`): iphone, android, tablet, macbook, monitor y browser, con tonos carbón, espresso, crema y arena, sombra, hora y batería, avisos que entran por arriba, y zoom y foco adentro de la pantalla (`zoom`, `focusX`, `focusY`). La pantalla muestra una foto, un video del dueño o `capture:<id>`. Las mismas formas viven en el estudio de Ovante (`lminervino18/ovante`, `devices.ts`) para flyers y PDFs.
- **Capturas** (`studio/capture.ts`): el plan trae `captures`, cada una con un origen (`demo` o una `url` que el dueño nombró en `apps`), un viewport (celular 390×844 a doble densidad, o computadora 1440×900) y pasos cerrados (esperar, clic, pasar el cursor, escribir, tecla, scroll) que apuntan al elemento por su texto visible, su etiqueta o, si no hay otra, un selector. El navegador es el de Remotion (Chromium headless) manejado con `playwright-core`; las imágenes salen del propio navegador (JPEG a 24 cuadros por segundo, con cursor y toques dibujados en la página) y ffmpeg las junta en un MP4 de 30 cuadros. Todas las capturas del plan arrancan juntas y comparten estado: el pedido que el cliente confirma en el celular aparece solo en el panel de la computadora. Si un paso falla (el texto no está en pantalla), el planificador recibe el motivo y reescribe los pasos, hasta dos veces. Una grabación se reutiliza si su especificación no cambió.
- **Seguridad de las capturas**: solo las demos propias (en el loopback del contenedor) y las direcciones que el dueño nombró en el pedido, que además tienen que resolver a direcciones públicas; cada pedido del navegador se vuelve a revisar contra direcciones privadas, la navegación no sale del sitio, no hay service workers ni descargas. No hay pasos que ejecuten código.
- **Demos** (`studio/demo`): una pizzería y un club de pádel de fantasía (marca «Demo» a la vista), cada uno con la aplicación del cliente y el panel del comerciante, con estado en vivo. Se usan cuando todavía no hay un producto para grabar; el anuncio dice que es una aplicación de demostración.
- **Muestras**: `studio_samples` con `which: ["pizzeria", "padel"]`, o `pnpm --filter @jarvis/server studio:samples pizzeria padel`.

Pendiente: material real de canchas y negocios (bancos de imágenes con licencia comercial, hace falta una clave), registro de recursos y licencias por proyecto, perspectiva y 3D de dispositivos.

## Pruebas de aceptación

`studio_samples` (o `pnpm --filter @jarvis/server studio:samples`) genera las cuatro con material propio y sin costo: Lorenzo+Juan vertical 12 s, eclipse horizontal 30 s con voz, auriculares 3D vertical 10 s y la edición «Próximamente» de la primera.

Medido en un sandbox de 2 núcleos (no en el VPS), con la voz Piper que se quitó el 2026-12-23 (por eso el costo 0):

| Prueba | Duración | Render | Total | Tamaño | Costo |
|---|---|---|---|---|---|
| Lorenzo+Juan 1080x1920 | 12,0 s | 72 s | 77 s | 2,3 MB | 0 USD |
| Eclipse 1920x1080 | 30,0 s | 85 s | 95 s | 2,9 MB | 0 USD |
| Auriculares 3D 1080x1920 | 10,0 s | 1379 s | 1390 s | 11 MB | 0 USD |
| Edición «Próximamente» | 12,0 s | 6 s (1 escena nueva, 2 reutilizadas) | 14 s | 2,4 MB | 0 USD |

El 3D es lento (unos 4,6 s por cuadro). Con ElevenLabs el costo estimado (no medido) es de 0,04 USD cada 1000 caracteres.

## Límites

Estado: tested with fixtures. El planificador no se probó con un modelo real; las pruebas usan planes escritos a mano. Sin ElevenLabs no hay narración.

## Videos for Ovante's Marketing (2026-12-22)

By the owner's request the Marketing space of the studio's workspace (Ovante) asks this studio for videos. `registerExternalStudioRoutes` (`apps/server/src/studio/external-routes.ts`) exposes four routes under `/api/external/studio`, enabled only when `OVANTE_VIDEO_KEY` is set (the same key is in the workspace's `workspace.env`): create a video from a request (`request`, `format`, `durationSeconds`, `apps`, `attachmentIds`), read its state, download the ready MP4 and, since 2026-12-27 (owner's request), take the photos and logos a video has to show (`POST /files`, JSON with `name`, `mediaType` and base64 `data`, images up to 8 MB, saved as attachments named `ovante-…`). An order may only reference attachments uploaded that way, never the owner's own. They are deleted after 14 days (`UPLOAD_KEEP_DAYS`, checked at start and every six hours), well after the week a video lives in Ovante. The key opens only these routes and, since 2026-12-26, the ones Ovante orders products with (`docs/agents.md`); they are rate limited, at most three videos are open at once, and the video is made with Ovante's official brand, not JARVIS's own (2026-12-30, owner's request): `studio/ovante-brand.ts` gives the planner Ovante's palette, fonts, tone and facts, and the server saves the logo (the official ribbon, cream on transparent, `brand-ovante-logo.png`) as an attachment at start so any video can draw it without anybody uploading it. What the request says about colors or style still wins. Captures no longer fail when their steps take longer than `durationMs`: the recording just lasts as long as the steps need. The workspace polls and files the result in its «Creaciones» gallery, where it lasts a week unless pinned. Everything else in this document applies unchanged: one video at a time in the `video` container.

Voices (2026-12-23): the same routes also list ElevenLabs voices (`GET /api/external/voices`, library by default or `scope=cuenta` for the account's own) and make a short MP3 sample of any voice with the model the videos use (`POST /api/external/voices/sample`, at most 300 characters, cached, 20 a minute; a library voice is added to the account the first time it is heard). A video asked from outside takes `voiceId` (`StudioRequest.voiceId`, used by the narrator instead of `ELEVENLABS_VOICE_ID`) and is always the plain `natural` voice or none, never JARVIS's effect. Listing and adding voices needs an ElevenLabs key with the `voices_read` and `voices_write` permissions; speaking only needs text to speech.
