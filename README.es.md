<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/brand/froede_logooscuro.svg"><img src="docs/brand/froede_logoclaro.svg" alt="froede" height="88"></picture>

# froede

**Front + edit + code.**

Un toolkit ligero para editar el código detrás de una web o app en ejecución haciendo clic en lo que ves - sin bucear en el código fuente, sin necesitar un IDE completo.

<a href="https://chromewebstore.google.com/detail/froede/clfpgnbnfgaabdoiadjfkhfhmnfemeba"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/readme/download-chrome-dark.es.svg"><img src=".github/readme/download-chrome-light.es.svg" alt="Instálala desde la Chrome Web Store"></picture></a>

[Licencia MIT](LICENSE) · [última versión](https://chromewebstore.google.com/detail/froede/clfpgnbnfgaabdoiadjfkhfhmnfemeba) · Chrome/Edge · sin cuenta · sin nube, sin telemetría, sin IA

[npm](https://www.npmjs.com/package/froede) · [Última release](https://github.com/Mun1to/froede/releases/latest) · [Seguridad](SECURITY.es.md) · [Guía de instalación](docs/INSTALAR.md) · [Investigación](docs/INVESTIGACION.md) · [English](README.md)

</div>

<p align="center"><img src="docs/screenshots/click-and-type.png" alt="Un párrafo editándose en la página de una panadería, con una barra pequeña al lado: tamaño, negrita, colores, alineación, duplicar, borrar y la marca de guardado"></p>

## Cómo funciona

<p align="center"><picture>
<source media="(prefers-color-scheme: dark) and (max-width: 600px)" srcset=".github/readme/how-it-works-dark-narrow.es.svg">
<source media="(max-width: 600px)" srcset=".github/readme/how-it-works-light-narrow.es.svg">
<source media="(prefers-color-scheme: dark)" srcset=".github/readme/how-it-works-dark.es.svg">
<img src=".github/readme/how-it-works-light.es.svg" alt="Consigue la extensión (una vez por navegador).: instálala desde la Chrome Web Store. Prepara tu proyecto.: Los HTML estáticos se saltan este paso - basta servir la carpeta en localhost. Si no, npx froede init (detecta tu vite.config, instala el plugin y lo cablea solo). Arranca el companion y emparéjalo.: npx froede imprime un puerto y un token de emparejamiento. Abre tu página en localhost, pega el puerto + token en el popup de la extensión, pulsa &quot;Save and test&quot; y luego &quot;Edit&quot;. Clic para seleccionar, doble clic para editar texto.: Cada cambio se guarda en el archivo real, y Ctrl+Z lo deshace sin salir de la página.">
</picture></p>

**Estado: publicado en la Chrome Web Store y en npm**. Texto, tamaño, color, tipografía, espaciado y atributos (alt, href, placeholder, src, title) editan de punta a punta en ambos targets (HTML estático y React + Vite), verificado contra archivos reales. También puedes **arrastrar elementos para moverlos** (con alineación a los elementos de alrededor, tipo Figma), **borrarlos** con Backspace y **deshacerlo todo con Ctrl+Z**. Las herramientas de layout completas y las animaciones siguen en el roadmap.

## Cómo funciona

|  |  |
|---|---|
| **HTML estático** | la extensión manda la ruta DOM del elemento; el companion la mapea sobre el archivo con parse5 (mismo algoritmo WHATWG que el navegador) y hace el splice del nodo de texto o del atributo `style="..."`. |
| **React + Vite** | un plugin de Vite mínimo (`vite-plugin-froede`, solo en dev) marca cada elemento con `data-froede-loc="src/App.tsx:4:6"`; el companion reparsea ese archivo y edita el texto JSX exacto o parchea el objeto `style={{}}`. El HMR de Vite muestra el cambio al instante. |
| **Los cambios de estilo son siempre inline y siempre scoped al elemento exacto** | nunca una regla de clase compartida, así que redimensionar una card nunca mueve a sus hermanas. |
| **Seguridad** | solo loopback, Origin fijado al ID de la propia extensión froede (ni una web ni otra extensión pueden conectarse), token compartido (comparación en tiempo constante), y el companion físicamente no puede escribir fuera de la carpeta del proyecto donde arrancó. Cada edición verifica el valor actual antes de escribir y aborta si no coincide. |

## Capturas

<table>
<tr>
<td width="50%" valign="top"><img src="docs/screenshots/hero.png" alt="Una landing corriendo en localhost"><br>Antes</td>
<td width="50%" valign="top"><img src="docs/screenshots/text-edit.png" alt="Un título editándose en el sitio"><br>Editando texto</td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top"><img src="docs/screenshots/move-guides.png" alt="Un elemento arrastrándose, con una guía vertical que lo centra en su contenedor"><br>Moviendo: guías de centrado</td>
<td width="50%"></td>
</tr>
</table>

## Haz clic y escribe

- **Un clic y ya estás escribiendo.** El cursor cae donde has pulsado. Esc sale del texto, y otro Esc suelta la pieza.
- **Una barra pequeña al lado de la pieza, solo con lo que le sirve:** tamaño, negrita, colores, alineación, enlace, imagen, duplicar y borrar. «...» abre el panel entero. Se aparta para no tapar lo que hay alrededor.
- **Se guarda solo** y lo dice en la barra. Ctrl+Z deshace cualquier cambio.
- **También sirve un archivo `.html` suelto**, abierto con doble clic: sin servidor, sin companion y sin instalar nada en el proyecto. Activa «Permitir acceso a URL de archivo» para froede en `chrome://extensions`, elige el archivo una vez y cada cambio va a él.
- **Claro u oscuro, en español o en inglés**, según tu navegador.

## Presentaciones

<p align="center"><img src="docs/screenshots/slides.png" alt="Una presentación en modo edición: todas las diapositivas en miniatura a la izquierda, la diapositiva en el centro y sus propiedades a la derecha"></p>

Una presentación hecha en HTML es una página web, así que froede también la edita. Activa el modo edición y la reconoce por cómo se comporta, sin framework ni preparación:

- **Todas las diapositivas en una lista, en miniatura.** Haz clic en una para ir a ella, arrástrala a otro sitio, duplícala o bórrala. El archivo cambia con ella, comentarios incluidos.
- **La presentación se queda quieta mientras editas.** Las flechas, los clics y la rueda ya no pasan de diapositiva, y las animaciones de entrada se terminan al momento.
- **Los tamaños y las posiciones son los de la diapositiva.** Si el escenario mide 1920 x 1080 y se encoge para caber en tu ventana, lo que se escribe sigue medido a 1920 x 1080.
- **Se da cuenta de las presentaciones generadas.** Si la página la escribe un script, froede te lo dice. Arráncalo en la carpeta que tiene también el script y las piezas, y cada cambio se guarda además en la pieza de la que sale, así que la próxima vez que la generes sigue ahí:

  ```bash
  npx froede --site public   # las páginas se sirven desde ./public, las piezas están aquí
  ```

Las diapositivas escritas en React se pueden editar, pero se reordenan en su propio archivo. Pruébalo con [`examples/slides`](examples/slides) y [`examples/slides-built`](examples/slides-built).

## Panorama (a mediados de 2026)

Antes de empezar, investigamos si ya existía algo así:

| Proyecto | Open source | Simple / ligero | Escribe en el código fuente real |
|---|---|---|---|
| [Onlook](https://github.com/onlook-dev/onlook) | Sí (Apache-2.0) | No - app completa, contenedor sandbox, solo Next.js + Tailwind | Sí |
| [Stagewise](https://github.com/stagewise-io/stagewise) | Sí | Sí - barra de herramientas en el navegador | Indirecto - pasa por un agente de IA conectado |
| [VisBug](https://github.com/GoogleChromeLabs/ProjectVisBug) | Sí (Apache-2.0) | Sí - extensión de navegador | No - solo DOM, efímero |
| [GrapesJS](https://github.com/GrapesJS/grapesjs) | Sí (BSD-3-Clause) | No - es un SDK para construir editores, no una herramienta para el usuario final | No - basado en exportación |
| [Plasmic](https://github.com/plasmicapp/plasmic) | Mixta (MIT núcleo / AGPL studio) | No - app Studio aparte | Basado en "Publish", no en vivo |
| Chrome DevTools Workspaces | Nativo | Sí | Solo el panel Sources - los cambios de elemento/DOM no se guardan |

Ninguno combina "simple de señalar y hacer clic" con "escribe de verdad en tu código fuente, sin sandbox, sin intermediario de IA". Ese es el hueco al que apunta froede.

Detalle completo de la investigación en [`docs/INVESTIGACION.md`](docs/INVESTIGACION.md).

## Quickstart

1. **Consigue la extensión** (una vez por navegador): [instálala desde la Chrome Web Store](https://chromewebstore.google.com/detail/froede/clfpgnbnfgaabdoiadjfkhfhmnfemeba).

   > ¿Prefieres no pasar por la tienda, o quieres la build aún sin publicar? [Descarga el .zip de la última release](https://github.com/Mun1to/froede/releases/latest), descomprímelo, entra en `chrome://extensions`, activa el Modo desarrollador, pulsa "Cargar descomprimida" y elige la carpeta descomprimida.

2. **Prepara tu proyecto** (los HTML estáticos se saltan este paso - basta servir la carpeta en localhost):

   ```bash
   cd tu-proyecto
   npx froede init   # detecta tu vite.config, instala el plugin y lo cablea solo
   ```

3. **Arranca el companion y emparéjalo:**

   ```bash
   npx froede        # imprime un puerto y un token de emparejamiento
   ```

   Abre tu página en localhost, pega el puerto + token en el popup de la extensión, pulsa "Save and test" y luego "Edit". Clic para seleccionar, doble clic para editar texto - cada cambio se guarda en el archivo real, y Ctrl+Z lo deshace sin salir de la página.

   > ¿La cargaste descomprimida? Chrome le da a la extensión un ID por carpeta que el companion necesita reconocer. Copia el ID que aparece bajo la extensión en `chrome://extensions` y arranca el companion con él: `FROEDE_EXTENSION_ID=<ese-id> npx froede` (PowerShell: `$env:FROEDE_EXTENSION_ID="<ese-id>"; npx froede`). Cuando instales froede desde la Chrome Web Store esto no hace falta - su ID se confía por defecto.

Guía completa, con un prompt listo para pegarle a tu asistente de IA: [`docs/INSTALAR.md`](docs/INSTALAR.md).

## La idea

Señalas un elemento en una página o app en ejecución, lo cambias - texto, tamaño, color, tipografía, espaciado, atributos, su posición (arrastrar para mover) - o lo borras, y ese cambio llega al código fuente real. Sin sandbox. Sin un agente de IA como intermediario. Sin ser un cambio efímero en el DOM que desaparece al recargar. Tan simple e intuitivo como una extensión de devtools, no una app de diseño completa.

## En acción

Clic en cualquier elemento para seleccionarlo - aparecen tiradores en las esquinas (Shift+arrastre para trabar a un solo eje) y un panel con tamaño, color, tipografía, espaciado y los atributos editables del elemento. Arrástralo para moverlo - las guías lo alinean con los bordes y centros de los elementos de alrededor - y pulsa Backspace para borrarlo. Doble clic en un texto para editarlo en el sitio, con sus palabras resaltadas y sus enlaces. Las flechas mueven lo seleccionado de píxel en píxel, de diez en diez con Shift. Cada cambio se escribe directo en el archivo fuente real, y Ctrl+Z lo deshace.

## ¿Es seguro?

froede edita archivos de tu ordenador, así que esto importa: todo corre **en local** (sin nube, sin cuenta, sin telemetría, sin IA), la pieza que escribe archivos solo puede tocar la carpeta que tú le indicas, y cada parte está explicada en palabras normales en [SECURITY.es.md](SECURITY.es.md) - incluido lo que froede *nunca* puede hacer. Tu deshacer es Ctrl+Z, y `git diff` por detrás.

v0.5 edita texto plano visible, tamaño/color/tipografía/espaciado inline, y un allowlist seguro de atributos (href/src rechazan URLs de tipo script), y añade lo básico de layout - arrastrar para mover (con alineación inteligente respecto a los elementos cercanos), redimensionar y borrar, todo con undo/redo real (Ctrl+Z). Editar una instancia de un elemento generado por `.map()` ahora avisa y permite aislar el cambio en vez de reescribir todas las instancias en silencio. Duplicar elementos que no sean diapositivas y las animaciones siguen en el roadmap.

## Con Claude Code (o cualquier asistente de IA)

froede incluye un skill de [Claude Code](https://claude.com/claude-code) que lo arranca por ti: detecta si es HTML estático o React/Vite, levanta el companion y te guía para emparejar y editar. Copia [`.claude/skills/froede/`](.claude/skills/froede/SKILL.md) en tu propio `~/.claude/skills/` y luego solo di *"arranca froede aquí"* en cualquier proyecto.

¿Sin skill? Pega esto en tu sesión de IA:

> Configura froede (github.com/Mun1to/froede) para editar mi página de localhost haciendo clic. Detecta si es HTML estático o React/Vite (corre `npx froede init` una vez si es Vite), arranca el companion con `npx froede`, dame el puerto y el token para el popup de la extensión, y guíame para editar: clic para seleccionar, doble clic para texto, arrastrar para mover, Backspace para borrar; deshacer con `git diff`.

## No te fíes, compruébalo

No hace falta que te fíes. Abre [AI-AUDIT.md](AI-AUDIT.md), pega ese texto en tu IA y te dirá en tu idioma qué hace este programa de verdad: qué envía por internet, qué toca en tu ordenador y qué ejecuta al instalarse.

## Licencia

MIT - ver [LICENSE](LICENSE).

<br>

<p align="center">Hecho por <a href="https://munito.dev"><b>Munir Torres</b></a>. También suyo: <a href="https://adeorq.com">Adeorq</a> · <a href="https://vocript.app">VoCript</a> · <a href="https://winshotx.com">winshotx</a> · <a href="https://github.com/Mun1to/Expoal">Expoal</a> · <a href="https://github.com/Mun1to/hotkeyconfig">hotkeyconfig</a></p>
