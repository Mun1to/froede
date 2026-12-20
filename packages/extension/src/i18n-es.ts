/// <reference path="./types.d.ts" />
// Spanish for everything froede says. English is the key; a text that is not
// here simply shows in English.
froedeI18n.add({
  // the small bar
  "Edit this piece": "Editar esta pieza",
  "Move: drag me": "Mover: arrástrame",
  "Font size": "Tamaño de letra",
  Smaller: "Más pequeña",
  Bigger: "Más grande",
  Bold: "Negrita",
  "Text color": "Color del texto",
  "Background color": "Color de fondo",
  "Align text: {to}": "Alinear el texto: {to}",
  left: "izquierda",
  center: "centro",
  right: "derecha",
  "Link address": "Dirección del enlace",
  "Change image": "Cambiar la imagen",
  Apply: "Aplicar",
  Cancel: "Cancelar",
  "Duplicate (Ctrl+D)": "Duplicar (Ctrl+D)",
  "Delete (Delete)": "Borrar (Supr)",
  "Delete (Del)": "Borrar (Supr)",
  "More options": "Más opciones",
  Saved: "Guardado",
  "Ready: saving into {name}": "Listo: se guarda en {name}",

  // the full panel
  Place: "Posición",
  Size: "Tamaño",
  Color: "Color",
  Type: "Letra",
  Spacing: "Espacios",
  Attributes: "Atributos",
  Text: "Texto",
  Fill: "Fondo",
  Pad: "Relleno",
  Gap: "Margen",
  "Select what is around it (Shift+Enter)": "Seleccionar lo que lo rodea (Mayús+Intro)",
  "Deselect (Esc)": "Soltar (Esc)",
  "Slide {n} of {m}": "Diapositiva {n} de {m}",
  "<b>Click</b> to select and type, <b>drag</b> to move": "<b>Clic</b> para seleccionar y escribir, <b>arrastrar</b> para mover",
  "<b>Esc</b> leaves the text, <b>Esc</b> again lets go": "<b>Esc</b> sale del texto, <b>Esc</b> otra vez suelta la pieza",
  "<b>Ctrl+Z</b> undoes the last change": "<b>Ctrl+Z</b> deshace el último cambio",

  // slides
  Slides: "Diapositivas",
  "Slide {n}: {title}": "Diapositiva {n}: {title}",
  "Hide the slides": "Ocultar las diapositivas",
  "Undo (Ctrl+Z)": "Deshacer (Ctrl+Z)",
  "Redo (Ctrl+Shift+Z)": "Rehacer (Ctrl+Mayús+Z)",
  Copy: "Copiar",
  "<b>{by} makes this page.</b>": "<b>{by} crea esta página.</b>",
  "<b>{by} makes this page, and running it again erases these edits.</b>":
    "<b>{by} crea esta página, y si se vuelve a ejecutar borra estos cambios.</b>",
  "Each edit is also saved where it comes from, when that place is clear.":
    "Cada cambio se guarda también donde nace, cuando ese sitio está claro.",
  'To keep them, start froede in <b class="plain">{folder}</b> with':
    'Para conservarlos, arranca froede en <b class="plain">{folder}</b> con',
  "Slides written in React are put in order in their own file.":
    "Las diapositivas escritas en React se ordenan en su propio archivo.",

  // messages over the page
  "Click and type. Drag to move. Esc to finish.": "Haz clic y escribe. Arrastra para mover. Esc para terminar.",
  "{n} slides. Click and type. Drag to move. Esc to finish.":
    "{n} diapositivas. Haz clic y escribe. Arrastra para mover. Esc para terminar.",
  "froede: edit mode off": "froede: modo de edición apagado",
  "froede: a deck needs at least one slide": "froede: una presentación necesita al menos una diapositiva",
  "froede: copied": "froede: copiado",
  "froede: that is not a valid size": "froede: ese tamaño no vale",
  "froede: the browser did not allow copying": "froede: el navegador no ha dejado copiar",
  "froede: there is nothing bigger around it to select": "froede: no hay nada más grande alrededor para seleccionar",
  "froede: this deck would not go to that slide": "froede: la presentación no ha querido ir a esa diapositiva",
  "froede: this element is not mapped to source (no data-froede-loc - is vite-plugin-froede installed?)":
    "froede: este elemento no está enlazado con el código (falta data-froede-loc: ¿está instalado vite-plugin-froede?)",
  "froede: this piece cannot be moved, its layout or an animation holds it":
    "froede: esta pieza no se puede mover, su diseño o una animación la sujeta",
  "froede: the file changed outside froede, so the page was reloaded from it":
    "froede: el archivo cambió fuera de froede, así que la página se ha vuelto a cargar desde él",

  "edits to this page cannot be saved yet.": "los cambios de esta página todavía no se pueden guardar.",

  // loose files
  "this file was changed outside froede, so nothing was saved. The page reloads with what it says now":
    "este archivo ha cambiado fuera de froede, así que no se ha guardado nada. La página se vuelve a cargar con lo que pone ahora",
  "that file is not what this page shows. Choose the right one, or reload the page if you have just changed it":
    "ese archivo no es el de esta página. Elige el bueno, o vuelve a cargar la página si lo acabas de cambiar",
  "this file has to be read again, so nothing was saved. The page reloads by itself":
    "hay que volver a leer este archivo, así que no se ha guardado nada. La página se vuelve a cargar sola",
  "froede cannot read that file any more - choose it again": "froede ya no puede leer ese archivo: elígelo otra vez",
  "could not save into the file (see the extension's console)": "no se ha podido guardar en el archivo",
  "a loose file can only be a plain HTML page": "un archivo suelto solo puede ser una página HTML normal",
  "moving, copying or deleting whole slides of a loose file needs the companion for now (npx froede)":
    "mover, copiar o borrar diapositivas enteras de un archivo suelto necesita por ahora el ayudante (npx froede)",
  "nothing to undo": "no hay nada que deshacer",
  "nothing to redo": "no hay nada que rehacer",
  "cannot undo: the file changed outside froede since the edit - your own changes would be lost":
    "no se puede deshacer: el archivo ha cambiado fuera de froede y se perderían esos cambios",
  "cannot redo: the file changed outside froede since the edit - your own changes would be lost":
    "no se puede rehacer: el archivo ha cambiado fuera de froede y se perderían esos cambios",
  "To save your changes, choose this file once. After that every change saves by itself.":
    "Para guardar tus cambios, elige este archivo una vez. Después, cada cambio se guarda solo.",
  "Chrome asks again, now and then, for permission to save into the file. One click.":
    "Chrome vuelve a pedir, de vez en cuando, permiso para guardar en el archivo. Un clic.",
  "Choose the file": "Elegir el archivo",
  "Allow saving": "Permitir guardar",
  "Choose the file you are editing": "Elige el archivo que estás editando",
  "Choose {name}": "Elegir {name}",
  "Pick {name} once. froede checks it is the page that is open and, from then on, every change is saved into it by itself. Nothing is installed and nothing is uploaded.":
    "Elige {name} una vez. froede comprueba que es la página que tienes abierta y, desde entonces, cada cambio se guarda en él solo. No se instala nada y no se sube nada.",
  "Allow froede to save again": "Permitir otra vez que froede guarde",
  "Chrome asks again now and then. One click, and froede keeps saving into {name}.":
    "Chrome lo vuelve a preguntar de vez en cuando. Un clic y froede sigue guardando en {name}.",
  "Allow saving into {name}": "Permitir guardar en {name}",
  "It is another file": "Es otro archivo",
  "All set": "Todo listo",
  "froede saves into {name} by itself now. Go back to your page and edit.":
    "froede ya guarda en {name} solo. Vuelve a tu página y edita.",
  "You can close this window.": "Puedes cerrar esta ventana.",
  "Without permission to save, froede cannot write into the file. Try again and allow it.":
    "Sin permiso para guardar, froede no puede escribir en el archivo. Inténtalo otra vez y permítelo.",
  "Chrome did not let froede open the file ({why})": "Chrome no ha dejado que froede abra el archivo ({why})",

  // the window from the toolbar button
  "Connection to your project": "Conexión con tu proyecto",
  "Companion port": "Puerto del companion",
  "Pairing token": "Token de emparejamiento",
  "paste the token printed by npx froede": "pega el token que imprime npx froede",
  "Save and test": "Guardar y probar",
  "Run this in your project": "Ejecuta esto en tu proyecto",
  "Copy command": "Copiar el comando",
  Copied: "Copiado",
  "Edit this page": "Editar esta página",
  "Editing: press to stop": "Editando: pulsa para parar",
  "connecting...": "conectando...",
  "connected to {root}": "conectado a {root}",
  "no response": "sin respuesta",
  "Open the setting": "Abrir el ajuste",
  "To edit files on your computer, turn on “Allow access to file URLs” for froede. You only do it once.":
    "Para editar archivos de tu ordenador, activa «Permitir acceso a las URL de archivos» para froede. Solo se hace una vez.",
  "froede is not running on this page yet. Reload the page and press Edit again.":
    "froede aún no está funcionando en esta página. Recárgala y pulsa Editar otra vez.",
  "froede is not running on this page yet. Reload the page, then open this window again.":
    "froede aún no está funcionando en esta página. Recárgala y abre esta ventana otra vez.",
  "Ready: every change is saved into {name} by itself. Press Edit and click what you want to change.":
    "Listo: cada cambio se guarda solo en {name}. Pulsa Editar y haz clic en lo que quieras cambiar.",
  "Chrome asks again, now and then, for permission to save into {name}. Press Edit and allow it.":
    "Chrome vuelve a pedir, de vez en cuando, permiso para guardar en {name}. Pulsa Editar y permítelo.",
  "This page is a file on your computer. Press Edit and tell froede which one it is, only the first time. After that, everything saves itself.":
    "Esta página es un archivo de tu ordenador. Pulsa Editar y dile a froede cuál es, solo la primera vez. Después, todo se guarda solo.",
  "Connected to your project. Press Edit and click what you want to change.":
    "Conectado a tu proyecto. Pulsa Editar y haz clic en lo que quieras cambiar.",
  "Not connected to your project yet. In its folder, run  npx froede  and paste the token below.":
    "Aún no estás conectado a tu proyecto. En su carpeta, ejecuta  npx froede  y pega abajo el token.",
  "froede edits HTML files on your computer and pages on localhost. Open one of them and press the froede button again.":
    "froede edita archivos HTML de tu ordenador y páginas en localhost. Abre uno de ellos y pulsa otra vez el botón de froede.",
});
