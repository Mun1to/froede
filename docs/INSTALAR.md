# Instalar froede en tu proyecto (v0.3.1, publicado en npm)

Tres piezas: la **extensión** (una vez por navegador), el **companion** (uno por proyecto, corriendo) y, si el proyecto es React/Vite, el **plugin de Vite**.

## 1. Cargar la extensión (una sola vez por navegador)

1. [Descarga el .zip de la última release](https://github.com/Mun1to/froede/releases/latest) y descomprímelo.
2. Chrome/Edge -> `chrome://extensions` -> activar "Modo de desarrollador".
3. "Cargar descomprimida" -> elegir la carpeta descomprimida.

(Todavía no está en la Chrome Web Store - meta 5 del roadmap. Si ya la tenías cargada desde el código, alcanza con darle a **recargar (↻)** en su tarjeta tras actualizar.)

## 2. Configurar el proyecto (un comando)

```bash
cd tu-proyecto
npx froede init
```

Detecta el `vite.config.*`, **instala `vite-plugin-froede` de verdad** (con tu gestor de paquetes: pnpm/npm/yarn/bun, detectado por el lockfile), lo añade como primer plugin, y protege `.froede-token` en el `.gitignore`. Si no hay vite config, te dice cómo servir el proyecto estático - no hace falta nada más para HTML plano.

## 3. Arrancar el companion (cada vez que trabajes)

```bash
npx froede
```

Imprime el puerto (4519) y un token. **El token cambia cada vez que reinicias el companion** - si la extensión dice que no puede conectar, probablemente es un token viejo, no que el companion esté caído.

> **Atajo si trabajas desde el código fuente de froede** (`C:\proyectos\froede`, no vía npm): `C:\proyectos\froede\froede.bat C:\ruta\a\tu\proyecto` abre dev server + companion juntos. Si la página la genera un script, pasa la carpeta que lo contiene todo y, detrás, la que se sirve: `froede.bat C:\ruta\a\tu\proyecto public`.

## 4. Usar

1. Abrir la página en `http://localhost:...`
2. Popup de froede -> pegar puerto y token -> "Save and test" (debe mostrar la ruta del proyecto en verde).
3. "Edit" (el botón se pone verde y pasa a decir "Editing" mientras el modo está activo).
4. **Clic** sobre cualquier elemento -> lo selecciona: aparecen tiradores en las esquinas (arrastrar para redimensionar; Shift+arrastre = solo un eje) y un panel con tamaño/color/tipografía/espaciado/atributos.
5. **Doble clic** sobre un texto -> lo edita in-place -> Enter para guardar, Esc para cancelar.
6. **Arrastrar** lo mueve, las **flechas** lo mueven de píxel en píxel (de diez en diez con Shift) y **Supr** lo borra.
7. Todo cambio queda escrito en el archivo fuente real. Deshacer es **Ctrl+Z** (rehacer, Ctrl+Shift+Z), y `git diff` por detrás. La edición sigue encendida aunque la página se recargue.

**Si es una presentación en HTML**, froede la reconoce solo y pone a la izquierda la lista de diapositivas: clic para ir a una, arrastrar (o Alt+flechas) para cambiarla de sitio, Ctrl+D para duplicarla y Supr para borrarla. Si la genera un script, te avisa: arranca el companion en la carpeta que tiene el script y la página, con `npx froede --site <carpeta de la página>`, y cada cambio se guarda también en su origen.

**Límites:** en React no se editan `{expresiones}` ni componentes sin `data-froede-loc`, y las diapositivas no se reordenan; estilo = siempre inline en el elemento exacto (nunca toca una clase compartida); espaciado (padding/margin) es un único valor uniforme, no por lado; atributos = allowlist cerrado (alt/href/placeholder/src/title); sin animaciones.

¿Es seguro? Explicación en lenguaje llano: [`SECURITY.es.md`](../SECURITY.es.md).

---

## Prompt listo para pegar en la sesión de IA de tu proyecto

> Instala froede en este proyecto para poder editarlo visualmente desde el navegador (texto, tamaño, color, tipografía, espaciado y atributos - clic para seleccionar, doble clic para editar texto). Haz esto:
> 1. Con el cwd en la RAÍZ de este proyecto, corre `npx froede init` - instala el plugin de Vite (si aplica) y configura el `.gitignore` solo. Si tocó el `vite.config`, reinicia el dev server.
> 2. Arranca el companion en una terminal aparte, también desde la raíz: `npx froede`. Déjalo corriendo y dime el puerto y el token que imprime (el token cambia cada reinicio).
> 3. No toques nada más; froede no necesita más configuración. Las ediciones que haga con froede aparecerán como cambios en los archivos fuente (estilos inline, textos, atributos): son intencionales, no las reviertas.
