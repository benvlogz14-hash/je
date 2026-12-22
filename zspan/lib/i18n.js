// zspañol, the Spanish edition: the words the site prints, in Spanish.
// Templates and scripts write their words in English and pass them through t(): English pages get exactly that
// English, Spanish pages (everything under /es/) get the Spanish below. A phrase with no Spanish yet stays in
// English, and `node build.js` lists it, so nothing ever breaks.
//   t('More coverage')                     -> "Más cobertura" on Spanish pages
//   t('Page {n} of {pages}', { n, pages }) -> words in {braces} are filled in
//   n(count, '{n} update', '{n} updates')  -> the right one for the number
//   t('Watch|heading')                     -> "Watch" in English; the words after | only tell two Spanish uses apart
// PAGES is used while the site is built. SCRIPTS is also sent to every Spanish page as data for the browser
// scripts (window.zspan.t in js/site.js), so keep it to what the scripts print.
// The stories themselves are translated in content/es/ (see README: "zspañol").

let lang = 'en';
const missing = new Set();

const PAGES = {
  // The frame around every page (templates/layout.js)
  'Skip to the news': 'Saltar a las noticias',
  '{name} home': 'Inicio de {name}',
  'All sections': 'Todas las secciones',
  'Sections': 'Secciones',
  'Open the {name} menu': 'Abrir el menú de {name}',
  'All {name}': 'Todo en {name}',
  'Stories in this section will show up here.': 'Las notas de esta sección aparecerán aquí.',
  'More': 'Más',
  'Open the More menu': 'Abrir el menú Más',
  'Follow': 'Seguir',
  'Search': 'Buscar',
  'Switch to dark mode': 'Cambiar a modo oscuro', // the theme button before js/theme.js labels it (the same words)
  'About': 'Quiénes somos',
  'Standards and corrections': 'Normas y correcciones',
  'Contact and tips': 'Contacto y pistas',
  'Trending': 'Tendencias',
  'Live: {name}': 'En vivo: {name}',
  'Show {name} topics': 'Mostrar los temas de {name}',
  'Top': 'Portada',
  'Quick links': 'Accesos rápidos',
  'Home': 'Inicio',
  'Updates': 'Al minuto',
  'Watch|tab': 'Videos',
  'Live TV|tab': 'En vivo', // the phone bar's Live TV tab: as short as the header's red button
  'Live TV': 'TV en vivo',
  'Watch live': 'Ver en vivo',
  'Watch live|pill': 'En vivo', // the red button in the header: short, as on Spanish-language TV
  'Live TV|pill': 'TV en vivo',
  'Live updates': 'Al minuto',
  'Footer': 'Pie de página',
  'Watch and follow': 'Ver y seguir',
  'Newsletter': 'Boletín',
  'Standards': 'Normas',
  'Corrections': 'Correcciones',
  'Privacy': 'Privacidad',
  'All rights reserved.': 'Todos los derechos reservados.',

  // Cards, section heads, side columns (lib/h.js and the page templates)
  '{n} min read': '{n} min de lectura',
  '1 word': '1 palabra', // story pages: how long the story is, beside the reading time (lib/reading.js)
  '{n} words': '{n} palabras',
  'About {n} words': 'Unas {n} palabras',
  'See all': 'Ver todo',
  'All': 'Todo',
  'Photo here': 'Foto aquí', // the block shown where a picture will go (lib/h.js art())
  'Video here': 'Video aquí',
  'Advertisement': 'Publicidad',
  'More coverage': 'Más cobertura',
  'More top stories': 'Más noticias principales',
  'More news': 'Más noticias',
  'See all updates': 'Ver todas las actualizaciones',
  'No updates yet today.': 'Todavía no hay actualizaciones hoy.',
  'No {name} updates yet.': 'Todavía no hay actualizaciones de {name}.',

  // Home page
  'Top stories': 'Lo principal',
  'In the news': 'En las noticias',
  'Top story': 'Noticia principal',
  'No stories yet. Check back soon.': 'Todavía no hay notas. Vuelve pronto.',
  'Live 24/7 · Coming soon': 'En vivo 24/7 · Muy pronto',
  'On air now. The news, around the clock.': 'Al aire ahora. Las noticias, las 24 horas.',
  'Our 24/7 stream is on its way.': 'Nuestra transmisión 24/7 viene en camino.',
  'Go to the live page': 'Ir a la página en vivo',
  'Up next': 'A continuación',
  'Latest video': 'Lo último en video',
  'Watch|heading': 'Videos',
  'Live now': 'En vivo ahora',
  'Live 24/7': 'En vivo 24/7',
  'All video': 'Todos los videos',
  'All video|band': 'Ver todos', // the button beside the "Videos" heading of the Watch band (room for phones)
  '{name} topics': 'Temas de {name}',
  'More {name}': 'Más de {name}',
  'Most read': 'Lo más leído',
  'Show {n} more sections': 'Mostrar {n} secciones más',

  // Section and topic pages
  'More {name} stories': 'Más notas de {name}',
  'Newer': 'Más recientes',
  'Older': 'Anteriores',
  'Page {n} of {pages}': 'Página {n} de {pages}',
  'Older {name} stories': 'Notas anteriores de {name}',
  '{name}, page {n}': '{name}, página {n}',
  'The latest {name} news from {site}.': 'Las últimas noticias de {name} en {site}.',
  'Nothing here yet.': 'Aquí todavía no hay nada.',
  'We have not published any {name} stories so far.': 'Todavía no hemos publicado notas de {name}.',
  ' The top stories from the rest of {site} are below, and the live updates run all day.': ' Abajo están las noticias principales del resto de {site}, y las actualizaciones al minuto siguen todo el día.',
  ' Check the live updates, or head back to the front page.': ' Revisa las actualizaciones al minuto o vuelve a la portada.',
  'Front page': 'Portada',
  'and': 'y',
  'in': 'en',
  'Topic': 'Tema',
  'The latest on {name} from {site}.': 'Lo último sobre {name} en {site}.',
  'Related topics': 'Temas relacionados',
  'More from': 'Más de',

  // Story pages
  'Explainer': 'Explicación',
  'The background you need to follow this story.': 'El contexto que necesitas para seguir esta noticia.',
  'Analysis': 'Análisis',
  "A reporter's reading of the facts.": 'La lectura de los hechos de un periodista.',
  'Opinion': 'Opinión',
  "The writer's own view, not our news reporting.": 'La opinión de quien escribe, no nuestra cobertura informativa.',
  'Fact check': 'Verificación',
  'A claim, tested against the evidence.': 'Una afirmación, puesta a prueba con la evidencia.',
  ' (opens in a new tab)': ' (se abre en una pestaña nueva)',
  'Play the {name} video: {caption}': 'Reproducir el video de {name}: {caption}',
  'After': 'Después',
  'Before': 'Antes',
  'Slide to compare the two pictures': 'Desliza para comparar las dos fotos',
  'slideshow': 'galería',
  'Previous picture': 'Foto anterior',
  'Next picture': 'Foto siguiente',
  'Download': 'Descargar',
  'Press play to load it': 'Presiona play para cargarlo',
  'Pages of this story': 'Páginas de esta historia',
  'Next page': 'Página siguiente',
  'Press play to load the video': 'Presiona play para cargar el video',
  'Nothing loads from {name} until you press play. After that, {name} may set cookies.': 'Nada se carga desde {name} hasta que presiones play. Después, {name} puede guardar cookies.',
  'Open on {name}': 'Abrir en {name}',
  'Opens in a new tab. Nothing from {name} loads on this page.': 'Se abre en una pestaña nueva. Nada de {name} se carga en esta página.',
  "What we don't know yet": 'Lo que aún no sabemos',
  'Sources': 'Fuentes',
  'How we reported this': 'Cómo hicimos esta nota',
  'Every correction we have made': 'Todas nuestras correcciones',
  'Share this story': 'Compartir esta nota',
  'What to know': 'Lo que debes saber',
  'Corrected': 'Corregido',
  'Corrected {date}': 'Corregido el {date}',
  'Live updates|event': 'En vivo',
  'This story has no Spanish version yet.': 'Esta nota todavía no tiene versión en español.',
  'Published': 'Publicado',
  'Topics in this story': 'Temas de esta nota',
  'More in {name}': 'Más en {name}',
  'Latest stories': 'Últimas notas',

  // Live updates page (templates/latest.js)
  'Short, confirmed updates as the news comes in. This page refreshes by itself.': 'Actualizaciones breves y confirmadas a medida que llegan las noticias. Esta página se actualiza sola.',
  'Refreshes by itself.': 'Se actualiza sola.',
  'Show one section': 'Mostrar una sección',
  'Show older updates': 'Mostrar actualizaciones anteriores',
  'These are the newest {n} updates. Older ones load with JavaScript switched on.': 'Estas son las {n} actualizaciones más recientes. Las anteriores se cargan con JavaScript activado.',
  'You are all caught up': 'Estás al día',
  'More from {site}': 'Más de {site}',
  'Open': 'Abrir',
  'The latest from {site}, minute by minute: short, confirmed updates that refresh by themselves.': 'Lo último de {site}, minuto a minuto: actualizaciones breves y confirmadas que se actualizan solas.',

  // Live TV page (templates/live.js)
  'AM': 'a.m.',
  'PM': 'p.m.',
  '{from} to {to} ET': '{from} a {to} ET',
  'live|wordmark': 'en vivo',
  'Watch the latest video': 'Ver el video más reciente',
  'Watch video': 'Ver videos',
  'Press to start the stream': 'Presiona para iniciar la transmisión',
  'Sound': 'Sonido',
  'On now and up next': 'Ahora y a continuación',
  'Later': 'Más tarde',
  'Full schedule': 'Programación completa',
  'Schedule': 'Programación',
  'Times are Eastern Time (New York).': 'Los horarios están en hora del Este (Nueva York).',
  'Sample': 'Muestra',
  'stream|sample': 'de transmisión',
  'All updates': 'Todas las actualizaciones',
  'All updates|link': 'Ver todas',
  'Watch {title}: the {site} 24/7 news stream, what is on now, the schedule and live updates as they happen.': 'Mira {title}: la transmisión de noticias 24/7 de {site}, lo que hay al aire ahora, la programación y las actualizaciones al minuto.',

  // Video (templates/video.js, lib/watch.js)
  'the {name} row': 'la fila {name}',
  'No videos yet. Check back soon.': 'Todavía no hay videos. Vuelve pronto.',
  'All videos': 'Todos los videos',
  'Filter videos by section': 'Filtrar videos por sección',
  'No videos in this section yet.': 'Todavía no hay videos en esta sección.',
  'Show more videos': 'Mostrar más videos',
  'Watch zspan: explainers, interviews and shorts on the news that matters.': 'Mira zspañol: explicaciones, entrevistas y shorts sobre las noticias que importan.',
  'Related stories': 'Notas relacionadas',
  'Short': 'Short',
  'Picture: {credit}': 'Imagen: {credit}',
  '{n} minute': '{n} minuto',
  '{n} minutes': '{n} minutos',
  '{n} second': '{n} segundo',
  '{n} seconds': '{n} segundos',
  'Scroll {what} back': 'Mover {what} hacia atrás',
  'Scroll {what} forward': 'Mover {what} hacia adelante',
  'Watch the short: {title}': 'Ver el short: {title}',
  'One story, under a minute': 'Una noticia en menos de un minuto',
  'the shorts': 'los shorts',
  'On now: {name}': 'Ahora: {name}',
  'On air now': 'Al aire ahora',
  'The 24/7 stream, the schedule and live updates': 'La transmisión 24/7, la programación y las actualizaciones al minuto',
  'Open the video page': 'Abrir la página del video',
  'the Up next list': 'la lista A continuación',
  'Playing': 'Reproduciendo',
  'Watch the short': 'Ver el short',

  // Live coverage of one event (templates/event.js, lib/event.js)
  'Live coverage: {name}': 'Cobertura en vivo: {name}',
  'Follow live': 'Seguir en vivo',
  '{n} more live': '{n} más en vivo',
  'Newest updates': 'Actualizaciones más recientes',
  'Live:': 'En vivo:',
  'Read the full story': 'Lee la nota completa',
  'See all live coverage': 'Ver toda la cobertura en vivo',
  'The story so far': 'La historia hasta ahora',
  'What we know': 'Lo que sabemos',
  'Show all': 'Mostrar todo',
  'Key moments': 'Momentos clave',
  'The biggest developments will be listed here as the story moves.': 'Aquí aparecerán los hechos más importantes a medida que avance la historia.',
  'How the updates are shown': 'Cómo se muestran las actualizaciones',
  'Newest': 'Recientes',
  ' first|newest': ' primero',
  'Oldest': 'Antiguas',
  ' first|oldest': ' primero',
  ' only': ' solamente',
  'New updates arrive by themselves when JavaScript is on. Without it, reload the page to see the newest ones.': 'Las nuevas actualizaciones llegan solas cuando JavaScript está activado. Sin él, vuelve a cargar la página para ver las más recientes.',
  'No updates yet. The first one will appear here.': 'Todavía no hay actualizaciones. La primera aparecerá aquí.',
  'More live coverage': 'Más cobertura en vivo',
  'All live coverage': 'Ver todas',
  'How it happened': 'Cómo pasó',
  'The biggest stories, minute by minute. One page per event, with short, confirmed updates as they come in.': 'Las noticias más grandes, minuto a minuto. Una página por evento, con actualizaciones breves y confirmadas a medida que llegan.',
  'Nothing is being covered live right now. When a big story breaks, it will be here. For everything else, see': 'Ahora mismo no hay ninguna cobertura en vivo. Cuando haya una gran noticia, estará aquí. Para todo lo demás, mira',
  'the live updates feed': 'las actualizaciones al minuto',
  'Earlier coverage': 'Coberturas anteriores',
  'Looking for quick updates on everything else? See': '¿Buscas actualizaciones rápidas sobre todo lo demás? Mira',
  'Live coverage from {site}: the biggest stories, minute by minute, with short, confirmed updates as they come in.': 'Cobertura en vivo de {site}: las noticias más grandes, minuto a minuto, con actualizaciones breves y confirmadas a medida que llegan.',

  // Search page (templates/search.js)
  'Search {site}': 'Buscar en {site}',
  'Search the news': 'Busca en las noticias',
  'Clear the search': 'Borrar la búsqueda',
  'Search needs JavaScript switched on. You can still browse by section below.': 'La búsqueda necesita JavaScript activado. Igual puedes explorar por sección abajo.',
  'Browse': 'Explorar',
  'Latest updates': 'Últimas actualizaciones',
  'Search {site} stories, live coverage, topics, video and live updates.': 'Busca notas, coberturas en vivo, temas, videos y actualizaciones al minuto de {site}.',
  'short shorts': 'short shorts corto cortos video vertical',

  // Newsletter (templates/newsletter.js, lib/newsletter.js)
  'Leave this empty': 'Deja esto vacío',
  'Your email': 'Tu correo',
  'you@example.com': 'tu@ejemplo.com',
  'Sign up': 'Suscribirme',
  'Free. One email each weekday morning. Unsubscribe any time.': 'Gratis. Un correo cada mañana de lunes a viernes. Te das de baja cuando quieras.',
  'The news you need before your first class or shift. Five minutes, every weekday morning. Free.': 'Las noticias que necesitas antes de tu primera clase o tu turno. Cinco minutos, cada mañana de lunes a viernes. Gratis.',
  'What you get': 'Qué recibes',
  'The five stories that matter today, each in a few lines.': 'Las cinco noticias que importan hoy, cada una en pocas líneas.',
  'What changed overnight, with links to the full reporting.': 'Lo que cambió durante la noche, con enlaces a la cobertura completa.',
  'One thing explained properly.': 'Un tema explicado a fondo.',
  'Nothing else. Unsubscribe with one click.': 'Nada más. Te das de baja con un clic.',
  "You're on the list": 'Ya estás en la lista',
  'Thanks for signing up to {name}. Your first edition arrives on the next weekday morning.': 'Gracias por suscribirte a {name}. Tu primera edición llega la próxima mañana de lunes a viernes.',
  'Back to the news': 'Volver a las noticias',
  'Sign up for {name}, the {site} newsletter.': 'Suscríbete a {name}, el boletín de {site}.',
  'Signed up': 'Suscripción lista',

  // Saved stories, citations, people and the support box (lib/reader.js, templates/saved.js, templates/people.js)
  'Saved stories': 'Notas guardadas',
  'Saved|page': 'Guardadas',
  'Stories you saved, in your own groups.': 'Las notas que guardaste, en tus propios grupos.',
  'Your saved stories stay in this browser, on this device. Clearing your browsing data clears them too.': 'Tus notas guardadas se quedan en este navegador, en este dispositivo. Si borras los datos de navegación, también se borran.',
  'Saving stories needs JavaScript switched on.': 'Para guardar notas necesitas JavaScript activado.',
  'Save: {title}': 'Guardar: {title}',
  'Save or cite this story': 'Guarda o cita esta nota',
  'Cite this story': 'Citar esta nota',
  'The stories you save, and the groups you put them in, are kept the same way: only in this browser. We cannot see them.': 'Las notas que guardas, y los grupos donde las pones, se quedan igual: solo en este navegador. No podemos verlas.',
  'People': 'Equipo',
  'Who reports, edits and makes {name}.': 'Quiénes reportan, editan y hacen {name}.',
  'All stories by {name}': 'Todas las notas de {name}',
  'Stories by {name}': 'Notas de {name}',
  'About {name}': 'Acerca de {name}',
  'No stories yet.': 'Todavía no hay notas.',
  'Covers': 'Cubre',
  'Based in': 'Trabaja desde',
  'Email': 'Correo',
  'Links': 'Enlaces',
  'Formerly at {name}': 'Antes en {name}',
  'This person is made up, to show what a reporter page looks like.': 'Esta persona es inventada, para mostrar cómo se ve la página de un periodista.',
  'The people here are made up, to show the layout. Replace them with the real newsroom.': 'Estas personas son inventadas, para mostrar el diseño. Cámbialas por la redacción real.',
  'Support {name}': 'Apoya a {name}',
  'Donate': 'Donar',

  // Corrections and privacy (templates/trust.js)
  'No corrections yet. When we get something wrong, it will be listed here.': 'Todavía no hay correcciones. Cuando nos equivoquemos, aparecerá aquí.',
  'When we get something wrong, we fix it, say so at the end of the story, and list it here. Spotted a mistake? Tell us through the contact details on the About page.': 'Cuando nos equivocamos, lo corregimos, lo decimos al final de la nota y lo anotamos aquí. ¿Viste un error? Avísanos con los datos de contacto de la página Quiénes somos.',
  'Every correction {site} has published.': 'Todas las correcciones que ha publicado {site}.',
  'our newsletter': 'nuestro boletín',
  'Draft for review': 'Borrador para revisar',
  'How {site} handles your information. This draft describes how the site is built today; have it checked before launch.': 'Cómo trata {site} tu información. Este borrador describe cómo está hecho el sitio hoy; hay que revisarlo antes del lanzamiento.',
  'What we collect': 'Qué guardamos',
  'Reading {site} needs no account. We do not use advertising trackers or tracking cookies.': 'Para leer {site} no necesitas una cuenta. No usamos rastreadores publicitarios ni cookies de rastreo.',
  'If you sign up for {nl}, we keep your email address so we can send it. It is stored with our website host (Netlify) and used for nothing else.': 'Si te suscribes a {nl}, guardamos tu correo para poder enviártelo. Se guarda con nuestro proveedor de alojamiento web (Netlify) y no se usa para nada más.',
  'Videos and posts from other sites': 'Videos y publicaciones de otros sitios',
  'Videos from YouTube or Vimeo and posts from TikTok, Instagram or X do not load until you press them. Once you do, that site receives your visit under its own privacy policy.': 'Los videos de YouTube o Vimeo y las publicaciones de TikTok, Instagram o X no se cargan hasta que los presionas. Cuando lo haces, ese sitio recibe tu visita según su propia política de privacidad.',
  'What your browser remembers': 'Lo que recuerda tu navegador',
  'A few small choices, such as whether you muted Shorts or dismissed a breaking news bar, are kept in your own browser. They never leave your device and you can clear them at any time.': 'Algunas elecciones pequeñas, como si silenciaste los Shorts o cerraste un aviso de última hora, se guardan en tu propio navegador. Nunca salen de tu dispositivo y puedes borrarlas cuando quieras.',
  'One exception: if you pick English or Spanish with the EN or ES button, a small cookie (nf_lang) remembers that choice for a year, so the front page opens in that language. It holds only the language and is read only by our website host (Netlify).': 'Una excepción: si eliges inglés o español con el botón EN o ES, una pequeña cookie (nf_lang) recuerda esa elección durante un año, para que la portada se abra en ese idioma. Solo guarda el idioma y solo la lee nuestro proveedor de alojamiento web (Netlify).',
  'Your choices': 'Tus opciones',
  'Every edition of {nl} has a one-click unsubscribe link. To have your email deleted, contact us through the About page.': 'Cada edición de {nl} tiene un enlace para darte de baja con un clic. Para que borremos tu correo, contáctanos desde la página Quiénes somos.',
  'How {site} handles your information.': 'Cómo trata {site} tu información.',

  // About and "not found" (templates/pages.js)
  'About {site}': 'Acerca de {site}',
  'On this page': 'En esta página',
  'What the labels mean': 'Qué significan las etiquetas',
  'Related pages': 'Páginas relacionadas',
  'RSS feed': 'Fuente RSS',
  'Draft': 'Borrador',
  'This page is placeholder text. The founders still need to replace it with the real details before launch.': 'Esta página es texto provisional. Los fundadores todavía tienen que cambiarlo por los datos reales antes del lanzamiento.',
  'Draft: say here who runs {site}, where it is based, how it is paid for, and what readers can expect from it every day.': 'Borrador: aquí va quién dirige {site}, dónde tiene su sede, cómo se financia y qué puede esperar el público cada día.',
  'Most of what you read here is news reporting. Anything else carries a label right under its headline:': 'Casi todo lo que lees aquí es periodismo informativo. Todo lo demás lleva una etiqueta justo debajo del titular:',
  'Every story shows when it was published, when it was last updated and about how long it takes to read. Red is only used for live coverage and breaking news.': 'Cada nota muestra cuándo se publicó, cuándo se actualizó por última vez y cuánto tiempo toma leerla, más o menos. El rojo solo se usa para la cobertura en vivo y la última hora.',
  'Draft: the editorial standards go here. The points below are a suggested outline, not a published policy.': 'Borrador: aquí van las normas editoriales. Los puntos de abajo son un esquema sugerido, no una política publicada.',
  'How facts are checked before a story or a live update is published.': 'Cómo se verifican los datos antes de publicar una nota o una actualización.',
  'How sources are named, and when a source may stay anonymous.': 'Cómo se nombra a las fuentes y cuándo una fuente puede quedar en el anonimato.',
  'How news reporting is kept apart from opinion and from paid content.': 'Cómo se separa el periodismo informativo de la opinión y del contenido pagado.',
  'How a mistake is corrected. The site already shows a dated correction note at the bottom of a corrected story.': 'Cómo se corrige un error. El sitio ya muestra un aviso de corrección con fecha al final de una nota corregida.',
  'Every correction we publish is also listed in one place:': 'Todas las correcciones que publicamos también aparecen en un solo lugar:',
  'see all corrections': 'ver todas las correcciones',
  'Draft: tell readers how to report an error and how quickly they can expect an answer.': 'Borrador: explica cómo reportar un error y en cuánto tiempo se puede esperar una respuesta.',
  "Draft: contact details are not set up yet. Add the newsroom's real contact address here, and a safe way to send a tip.": 'Borrador: los datos de contacto todavía no están listos. Agrega aquí la dirección de contacto real de la redacción y una forma segura de enviar una pista.',
  'General questions: to be added.': 'Preguntas generales: por agregar.',
  'News tips: to be added.': 'Pistas de noticias: por agregar.',
  'Corrections: to be added.': 'Correcciones: por agregar.',
  'About {site}, our standards and how to reach us.': 'Acerca de {site}, nuestras normas y cómo contactarnos.',
  "We can't find that page": 'No encontramos esa página',
  'The link may be old, or the address may have a typo. The news is still here.': 'Puede que el enlace sea viejo o que la dirección tenga un error. Las noticias siguen aquí.',
  'Page not found': 'Página no encontrada',
};

const SCRIPTS = {
  // Used by the browser scripts, and by the templates for the same words.
  // Times and the newsletter (js/site.js)
  'Just now': 'Ahora mismo',
  '{n} min ago': 'hace {n} min',
  '{n} hr ago': 'hace {n} h',
  '{n}d ago': 'hace {n} d',
  'This is a preview of the site, so nothing was sent. On the live site this signs you up.': 'Esta es una vista previa del sitio, así que no se envió nada. En el sitio real, esto te suscribe.',
  "You're signed up. Look out for your first edition next weekday morning.": 'Listo, ya tienes tu suscripción. Busca tu primera edición la próxima mañana de lunes a viernes.',
  'That did not go through. Check your connection and try again.': 'No se pudo enviar. Revisa tu conexión e inténtalo de nuevo.',

  // The ticker, the live updates lists and the Breaking bar (js/ticker.js, js/latest.js)
  'Breaking': 'Última hora',
  'Breaking news': 'Última hora',
  'Dismiss breaking news': 'Cerrar el aviso de última hora',
  'No live updates right now': 'No hay actualizaciones en este momento',
  'Earlier': 'Anteriores',
  'Today': 'Hoy',
  'Yesterday': 'Ayer',
  'Read more': 'Leer más',
  'Copy link': 'Copiar enlace',
  'Copy a link to this update': 'Copiar un enlace a esta actualización',
  '1 new update': '1 actualización nueva',
  '{n} new updates': '{n} actualizaciones nuevas',
  'Show 1 older update': 'Mostrar 1 actualización anterior',
  'Show {n} older updates': 'Mostrar {n} actualizaciones anteriores',
  'No updates in this section yet.': 'Todavía no hay actualizaciones en esta sección.',
  'No updates yet. Check back soon.': 'Todavía no hay actualizaciones. Vuelve pronto.',
  'Last checked {time} ET.': 'Última revisión: {time} ET.',
  'Link copied': 'Enlace copiado',
  'Not copied': 'No se copió',
  'Link is in the address bar': 'El enlace está en la barra de direcciones',
  'Loading older updates...': 'Cargando actualizaciones anteriores...',
  'Older updates could not load. Check your connection and try again.': 'No se pudieron cargar las actualizaciones anteriores. Revisa tu conexión e inténtalo de nuevo.',
  '{n} update': '{n} actualización',
  '{n} updates': '{n} actualizaciones',
  'Live': 'En vivo',
  'Ended': 'Finalizó',
  'Ended|badge': 'Finalizada',
  'Updated': 'Actualizado',
  'Live coverage': 'Cobertura en vivo',
  'In English': 'En inglés',

  // Live coverage of one event (js/event.js)
  'Watch': 'Ver',
  'Video': 'Video',
  '{name} video': 'Video de {name}',
  'Video · {name}': 'Video · {name}',
  'Play the {name} video': 'Reproducir el video de {name}',
  'Loads from {name} when you press play': 'Se carga desde {name} cuando presionas play',
  'On {host}': 'En {host}',
  'Opens {host} in a new tab': 'Abre {host} en una pestaña nueva',
  'Post on X': 'Publicación en X',
  'Video on TikTok': 'Video en TikTok',
  'Post on Instagram': 'Publicación en Instagram',
  'Post on Threads': 'Publicación en Threads',
  'Post on Bluesky': 'Publicación en Bluesky',
  'Post on Facebook': 'Publicación en Facebook',
  'Post on Reddit': 'Publicación en Reddit',
  'Key moment': 'Momento clave',
  'Catch up': 'Ponte al día',
  'Correction': 'Corrección',
  'By {name}': 'Por {name}',
  'Copy link to this update': 'Copiar el enlace a esta actualización',
  'New': 'Nueva',
  'Coverage ended': 'Cobertura finalizada',
  '1 new update below': '1 actualización nueva más abajo',
  '{n} new updates below': '{n} actualizaciones nuevas más abajo',
  '1 new update added.': '1 actualización nueva agregada.',
  '{n} new updates added.': '{n} actualizaciones nuevas agregadas.',
  '1 new update shown.': 'Se muestra 1 actualización nueva.',
  '{n} new updates shown.': 'Se muestran {n} actualizaciones nuevas.',
  'Show all {n}': 'Mostrar los {n}',
  'Show fewer': 'Mostrar menos',
  'Last update': 'Última actualización',
  'Live coverage began at {from}.': 'Cobertura en vivo desde {from}.',
  'Live coverage ran from {from} to {to}.': 'Cobertura en vivo: desde {from} hasta {to}.',
  'Live coverage ran from {from}.': 'Cobertura en vivo desde {from}.',
  'Keep reading': 'Sigue leyendo',
  'What happened': 'Lo que pasó',
  'Live: ': 'En vivo: ',
  'This live coverage has ended.': 'Esta cobertura en vivo terminó.',
  '1 new update waiting. Press the button at the top of the updates to show it.': '1 actualización nueva en espera. Presiona el botón arriba de las actualizaciones para verla.',
  '{n} new updates waiting. Press the button at the top of the updates to show them.': '{n} actualizaciones nuevas en espera. Presiona el botón arriba de las actualizaciones para verlas.',
  'Offline: updates paused': 'Sin conexión: actualizaciones en pausa',
  'This page updates by itself': 'Esta página se actualiza sola',
  'Could not copy': 'No se pudo copiar',
  'Share': 'Compartir',

  // Live TV (js/live.js)
  '{name} Live': '{name} En Vivo',
  'Tomorrow': 'Mañana',
  '{h} hr {m} min left': 'quedan {h} h {m} min',
  '{h} hr left': 'quedan {h} h',
  '{m} min left': 'quedan {m} min',
  '{from} to {to}': '{from} a {to}',
  'On now': 'Ahora',
  'Scheduled now': 'Programado ahora',
  'Times in your time zone ({zone}).': 'Horarios en tu zona horaria ({zone}).',
  'Times in your time zone.': 'Horarios en tu zona horaria.',
  'Off air': 'Fuera del aire',
  'Try again': 'Intentar de nuevo',
  'Tap for sound': 'Toca para activar el sonido',
  ', sample stream': ', transmisión de muestra',
  ', live stream': ', transmisión en vivo',
  'English': 'Inglés',
  'The stream did not load. We will keep trying every minute, or you can try again now.': 'La transmisión no cargó. Seguiremos intentando cada minuto, o puedes intentarlo de nuevo ahora.',
  'We are off air right now. Catch the latest video and live updates.': 'En este momento estamos fuera del aire. Mira los videos más recientes y las actualizaciones al minuto.',
  'Plays from YouTube': 'Se reproduce desde YouTube',
  'We are live, but this browser cannot play our stream. Try another browser, or open this page on your phone.': 'Estamos en vivo, pero este navegador no puede reproducir nuestra transmisión. Prueba con otro navegador o abre esta página en tu teléfono.',
  'Starting the stream': 'Iniciando la transmisión',
  'Sound on. This sample stream has no sound.': 'Sonido activado. Esta transmisión de muestra no tiene sonido.',
  'Sound on.': 'Sonido activado.',
  'Sound off.': 'Sonido desactivado.',
  'Pause': 'Pausar',
  'Play': 'Reproducir',
  'Sound off': 'Silenciar',
  'Sound on': 'Activar el sonido',
  'Captions': 'Subtítulos',
  'Captions off': 'Desactivar subtítulos',
  'Captions on': 'Activar subtítulos',
  'Captions on.': 'Subtítulos activados.',
  'Captions off.': 'Subtítulos desactivados.',
  'Full screen': 'Pantalla completa',
  'Exit full screen': 'Salir de pantalla completa',
  'The live stream has ended.': 'La transmisión en vivo terminó.',
  '{title} is on air now.': '{title} está al aire ahora.',

  // The video player and the Shorts viewer (js/player.js, js/shorts.js)
  'Video coming soon': 'Video muy pronto',
  'Play video: {title}': 'Reproducir el video: {title}',
  'Plays from {name}': 'Se reproduce desde {name}',
  "This video can't play in this browser yet. It is an HLS stream: Safari and some newer browsers play it as it is; others need the HLS player library (hls.js) added to the site.": 'Este video todavía no se puede reproducir en este navegador. Es una transmisión HLS: Safari y algunos navegadores nuevos la reproducen tal cual; otros necesitan que se agregue al sitio la librería de reproducción HLS (hls.js).',
  'This video could not be loaded. Check your connection and try again.': 'Este video no se pudo cargar. Revisa tu conexión e inténtalo de nuevo.',
  '{n} video': '{n} video',
  '{n} videos': '{n} videos',
  'Copy this link:': 'Copia este enlace:',
  'Shorts': 'Shorts',
  'Mute': 'Silenciar',
  'Close shorts': 'Cerrar shorts',
  'Previous short': 'Short anterior',
  'Next short': 'Siguiente short',
  'This short could not be loaded. Check your connection and try again.': 'Este short no se pudo cargar. Revisa tu conexión e inténtalo de nuevo.',
  'Play again': 'Volver a reproducir',
  'Open video page': 'Abrir la página del video',
  'Short {i} of {n}: ': 'Short {i} de {n}: ',
  "This short can't play in this browser. Open the video page to watch it.": 'Este short no se puede reproducir en este navegador. Abre la página del video para verlo.',

  // Saved stories and citations (js/saved.js, js/story.js)
  'Save': 'Guardar',
  'Saved': 'Guardada',
  'Saved in this browser': 'Guardada en este navegador',
  'Your groups': 'Tus grupos',
  'New group': 'Grupo nuevo',
  'Name of the group': 'Nombre del grupo',
  'Like: History paper': 'Por ejemplo: Trabajo de historia',
  'Add': 'Agregar',
  'Remove from saved': 'Quitar de guardadas',
  'See all saved': 'Ver todas las guardadas',
  'Close': 'Cerrar',
  'All saved': 'Todas',
  'Groups': 'Grupos',
  'Remove': 'Quitar',
  'Remove from group': 'Quitar del grupo',
  'Remove: {title}': 'Quitar: {title}',
  'Groups: {title}': 'Grupos: {title}',
  'Rename': 'Cambiar nombre',
  'Delete group': 'Borrar grupo',
  'Copy all citations': 'Copiar todas las citas',
  'Copy links': 'Copiar enlaces',
  'Citation style': 'Estilo de cita',
  'Copy': 'Copiar',
  'Copy {style}': 'Copiar {style}',
  'Undo': 'Deshacer',
  'Removed.': 'Quitada.',
  'Group deleted. Its stories are still saved.': 'Grupo borrado. Sus notas siguen guardadas.',
  'You already have a group with that name.': 'Ya tienes un grupo con ese nombre.',
  'Nothing saved yet': 'Todavía no hay nada guardado',
  'Press Save on any story and it will be waiting here.': 'Presiona Guardar en cualquier nota y te esperará aquí.',
  'Nothing in this group yet': 'Este grupo todavía está vacío',
  'Open All saved and press Groups on a story to add it.': 'Abre Todas y presiona Grupos en una nota para agregarla.',
  'Go to the front page': 'Ir a la portada',
  'This browser is not letting us save. Private windows and strict settings can block it.': 'Este navegador no nos deja guardar. Las ventanas privadas y algunos ajustes estrictos lo bloquean.',
  'Chicago footnote': 'Nota al pie Chicago',
  'Today is the date you read it. Check the result against your school or publisher\'s guide.': 'La fecha de consulta es hoy. Compara el resultado con la guía de tu escuela o editorial.',

  // Search (js/search.js) and the story page (js/story.js)
  'Stories': 'Notas',
  'Topics': 'Temas',
  'Updates|search': 'Actualizaciones',
  'Type a word or two. Results show up as you type.': 'Escribe una o dos palabras. Los resultados aparecen mientras escribes.',
  'Search could not load just now. Check your connection and try again.': 'La búsqueda no pudo cargar ahora. Revisa tu conexión e inténtalo de nuevo.',
  '1 story': '1 nota',
  '{n} stories': '{n} notas',
  'Searching...': 'Buscando...',
  '1 result for “{q}”': '1 resultado para “{q}”',
  '{n} results for “{q}”': '{n} resultados para “{q}”',
  'Nothing found for “{q}”. Check the spelling, or try fewer or different words.': 'No encontramos nada para “{q}”. Revisa la ortografía o prueba con menos palabras o con otras.',
  'Copied': 'Copiado',
  'The link could not be copied': 'No se pudo copiar el enlace',
};

// build.js calls use() before each edition is drawn (site: that edition's content, for the helpers that need it).
// Wording changed in the website editor (content/words.json: { en: { phrase: new words }, es: { ... } }), and every
// phrase the site used while it was built, which is the list that editor works from (dist/admin/site/words.json).
let custom = { en: {}, es: {} };
const used = new Map();
function setWords(w) { custom = { en: (w && w.en) || {}, es: (w && w.es) || {} }; }

function use(l, site) { lang = l === 'es' ? 'es' : 'en'; module.exports.site = site || null; }
const current = () => lang;

function t(key, vars) {
  let s = String(key);
  const cut = s.indexOf('|');
  if (cut > -1) s = s.slice(0, cut);
  if (lang === 'es') {
    const es = PAGES[key] != null ? PAGES[key] : SCRIPTS[key];
    if (es != null) s = es; else missing.add(String(key));
  }
  if (!used.has(String(key))) used.set(String(key), {});
  used.get(String(key))[lang] = s;
  const mine = custom[lang][key];
  if (typeof mine === 'string' && mine.trim()) s = mine;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m)) : s;
}
const n = (count, one, many, vars) => t(count === 1 ? one : many, Object.assign({ n: count }, vars));

const locale = () => (lang === 'es' ? 'es-US' : 'en-US');
const base = () => (lang === 'es' ? '/es' : '');
// The logo's word: zspan., or zspañol. on the Spanish pages.
const brand = () => (lang === 'es' ? 'zspañol' : 'zspan');

// A link to one of our pages, in the edition being built: "/story/x/" is "/es/story/x/" on the Spanish pages.
// Files every page shares (pictures, scripts, the live data, the editor) keep their one address.
const SHARED = /^\/(?:assets|js|data|admin|vault|tools)(?:\/|$)|^\/(?:site\.css|robots\.txt|sitemap\.xml)$/;
function localize(p) {
  if (typeof p !== 'string' || !/^\/(?!\/)/.test(p) || /^\/es(?:[/?#]|$)/.test(p) || SHARED.test(p)) return p;
  return '/es' + p;
}
const href = (p) => (lang === 'es' ? localize(p) : p);
// The same page in the other edition: "/es/story/x/" <-> "/story/x/".
const english = (p) => String(p || '/').replace(/^\/es(?=[/?#]|$)/, '') || '/';
const spanish = (p) => '/es' + english(p);

// The words the browser scripts need, as JSON for a Spanish page (nothing on English pages).
// On English pages: only the ones whose wording was changed in the website editor.
const forScripts = () => {
  const mine = Object.fromEntries(Object.entries(custom[lang]).filter(([k, v]) => SCRIPTS[k] != null && typeof v === 'string' && v.trim()));
  const all = lang === 'es' ? { ...SCRIPTS, ...mine } : mine;
  return Object.keys(all).length ? JSON.stringify(all).replace(/</g, '\\u003c') : '';
};

module.exports = { use, setWords, used, current, t, n, locale, base, brand, href, localize, english, spanish, forScripts, missing, PAGES, SCRIPTS, site: null };
