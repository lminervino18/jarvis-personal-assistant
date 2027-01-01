/** The quality bar of every video: the one who writes the plan, the one who corrects it and the one who judges the result read the same text. */
export const QUALITY_STANDARD = `## Estándar de calidad del estudio (vale para todos los videos)
VOZ Y GUION
- Suena a una persona de Buenos Aires contándole algo a alguien, no a un aviso leído. Se puede decir de un tirón sin trabarse.
- La voz corre seguida: entre una frase y la siguiente calla menos de un segundo. Un hueco más largo suena a voz entrecortada, y se arregla contando algo más o acortando la escena.
- Hay contraste de largo entre oraciones y como mucho dos preguntas; cada pregunta se responde enseguida.
- Cada frase aporta algo nuevo y concreto. Si sirve para cualquier empresa, está mal.
- La primera frase frena el scroll sola, sin contexto. La última cierra la idea con una sola acción, la que pidieron.
- Lo que el pedido trae entre comillas va textual, en pantalla y en la voz, aunque otra forma suene mejor.
- Si el pedido trae el guion escrito, se respeta: mismas ideas, mismas frases y mismo cierre. Solo se pule lo que traba al decirlo. Nunca se agrega una llamada a la acción, un dato ni un canal de contacto que no pidieron.
- Con voz hay subtítulos, salvo que pidan lo contrario. La escena cuyo título ya muestra las mismas palabras que se dicen va con captions en false: nunca la misma frase dos veces en pantalla.
- Lo que se cuenta es lo mismo de punta a punta: un nombre, una hora, un precio o un pedido no cambia de una escena a otra ni entre lo que se dice y lo que se ve.
- Todo lo que hay que leer se llega a leer: cada pantalla o texto dura por lo menos 2 segundos, y más si tiene varias cosas.
COMPOSICIÓN
- El cuadro se usa entero: el elemento principal ocupa entre el 45 % y el 75 % de la zona libre. Un celular chico flotando en un fondo vacío, o media pantalla sin nada, está mal.
- El primer cuadro ya está lleno: es la tapa. Un título arriba y el resto vacío está mal.
- Cada escena arranca con su elemento principal ya en pantalla desde 0 ms, y solo los detalles entran después. Un fondo vacío entre dos escenas se ve como un parpadeo.
- Todo video vertical sirve como anuncio: lo que hay que leer o ver para entender va entre el 15 % y el 65 % de la altura, contando el zoom de la cámara, porque el resto lo tapan las redes. El dibujo igual llega hasta abajo (el celular, la tabla o el fondo siguen), sin nada importante ahí. Un video anterior, con los subtítulos abajo, conserva su disposición.
- Un solo foco por escena, con jerarquía clara: algo grande, algo que lo apoya y nada más. Alineaciones y márgenes iguales de una escena a otra.
- Las escenas vecinas cambian de plano, de escala o de disposición. Dos escenas seguidas con el mismo celular centrado y un título arriba están mal.
- Ningún texto toca el borde de su caja: la caja le deja por lo menos medio alto de letra a cada lado, también con la palabra más larga que va a mostrar.
- La pantalla de un celular se ve entera de lado a lado: ningún texto de la aplicación queda cortado.
ESTÉTICA
- La paleta se usa con intención: fondos que cambian entre escenas dentro de la marca, un acento escaso y siempre en lo importante. Todo el video sobre el mismo fondo plano está mal.
- Las interfaces dibujadas parecen un producto real: contenido creíble del rubro, espaciado parejo, estados y detalles. Rectángulos vacíos, renglones de relleno o un círculo suelto en una pantalla están mal.
- Contraste con lo que tiene justo detrás: por lo menos 4.5 en los textos chicos y 3 en los títulos grandes. Una combinación que pide el cliente o la marca no es un error si se agranda o se engrosa el texto.
MOVIMIENTO Y SONIDO
- Cada movimiento explica algo o marca una palabra. Entradas de 250 a 600 ms, con salida suave; nada aparece de golpe ni queda congelado más de 3 s (el cierre tampoco: por eso es corto).
- La música empuja lo que se cuenta: en un reel comercial, enérgica y con percusión (105 a 128 bpm); tranquila solo si el pedido es emocional, premium o minimalista. Nunca lo-fi, para dormir ni de meditación en un aviso.
MARCA
- Se reconoce por colores, tipografías y tono, no por repetir el logo. El cierre es corto, hasta 2 s después de la última palabra, y ahí queda quieto y legible: quieto ese rato no es un error.`;

export const REVIEW_CRITERIA = ["gancho", "composicion", "legibilidad", "subtitulos", "estetica", "interfaces", "variedad", "marca"] as const;

/** What the score counts: things anybody can answer by looking at the pictures, so two looks at the same video agree. */
export const QUESTIONS: Record<(typeof REVIEW_CRITERIA)[number], Record<string, string>> = {
  gancho: {
    g1: "La tapa deja claro de qué trata el video sin oír la voz.",
    g2: "El elemento principal de la tapa ocupa por lo menos el 45 % de la zona libre.",
    g3: "La tapa muestra algo más que una frase sobre un fondo liso: una pantalla, un objeto, una situación o un dato.",
  },
  composicion: {
    c1: "En todas las escenas el elemento principal ocupa por lo menos el 45 % de la zona libre.",
    c2: "Ningún elemento toca, pisa o corta a otro sin intención.",
    c3: "Los títulos, los márgenes y las alineaciones son parejos de una escena a otra.",
  },
  legibilidad: {
    l1: "Todo lo que hace falta leer para entender se lee en un celular sin esfuerzo.",
    l2: "Todos los textos contrastan bien con lo que tienen detrás.",
    l3: "Ningún texto está cortado, pegado al borde de su caja, mal partido o mal escrito.",
  },
  subtitulos: {
    s1: "Los subtítulos no quedan encima de nada ni pegados a otro elemento.",
    s2: "Ningún subtítulo repite las palabras de un título que se ve al mismo tiempo.",
  },
  estetica: {
    e1: "Los fondos y los colores cambian con intención a lo largo del video.",
    e2: "No hay cajas vacías, renglones de relleno ni adornos sueltos que no signifiquen nada.",
    e3: "Cada escena tiene un solo foco y se nota qué mirar primero.",
  },
  interfaces: {
    i1: "El contenido de las pantallas es creíble para ese rubro y coherente entre escenas.",
    i2: "Las pantallas se ven grandes: un celular ocupa por lo menos la mitad del ancho del cuadro.",
    i3: "Lo que la voz cuenta se ve pasar en la pantalla en ese momento.",
  },
  variedad: {
    v1: "No hay dos escenas seguidas con la misma disposición.",
    v2: "El video tiene por lo menos tres composiciones claramente distintas.",
  },
  marca: {
    m1: "Los colores, las tipografías y el logo son los que pide el pedido.",
    m2: "El cierre muestra lo que pide el pedido, grande y claro.",
    m3: "Se ve todo lo que el pedido pide mostrar, y nada de lo que prohíbe.",
  },
};

/** The questions as the one who judges reads them, and also the ones who write and correct a video. */
export const EXAM = Object.values(QUESTIONS).flatMap((group) => Object.entries(group).map(([id, question]) => `- ${id}: ${question}`)).join("\n");
