# Cambios

Lo que cambia en cada versión. Mientras trabajás, anotá los cambios en «Sin publicar»; `npm run release -- X.Y.Z`
los pasa a la versión nueva y ese texto es el que se ve al actualizar.

## [Sin publicar]

## [2.1.1] - 2026-12-29

- Clave nueva para firmar las actualizaciones: esta versión se instala a mano una vez; las siguientes llegan solas a la app.

## [2.1.0] - 2026-12-29

- El notch se une al borde de la pantalla con curvas, también al llevarlo contra un costado.
- Animaciones: el notch se agranda y se achica con fluidez, las vistas entran del lado del botón que tocaste y los selectores deslizan su fondo.
- Proyectos abiertos siempre a la vista: el notch plegado es una isla con un ícono por proyecto, del color del proyecto. El anillo muestra su estado; el que está al frente, el que pide permiso y el que tiene el mouse encima se abren y cuentan qué pasa. Un clic lo trae al frente.
- «Ocio»: un lugar siempre presente en la isla para usar la PC fuera de los proyectos. Minimiza sus ventanas (sin cerrarlas) y muestra qué programa estás usando.
- Un grupo ya abierto ofrece «Al frente» y «Cerrar» en vez de abrirse de nuevo. Cerrar no toca un navegador que ya tenías abierto de antes.
- Disposición de ventanas: además de arrastrar, cada columna o fila puede tener un tamaño fijo en píxeles.

## [2.0.0] - 2026-12-05

- Barra de trabajo en cualquier borde: izquierda, derecha, arriba o abajo, oculta o fija. Se elige en «Barra de trabajo» (en la app).
- Los grupos se ordenan arrastrándolos en la barra; el orden es el mismo en la app y en los atajos (Ctrl+Alt+N es el grupo N de la barra: si está abierto lo trae al frente, si no lo abre).
- Barra más clara: todos los íconos con su color; los abiertos se marcan con una pestaña verde del lado del borde y el que está al frente, con una más larga. Doble clic en uno abierto lo trae al frente.
- Panel del grupo más compacto, como un HUD: estado en una línea, acción principal, accesos rápidos (editor, terminal, navegador, carpeta, tareas, notas, comandos, ajustes) y las primeras tareas. Elegir qué proyectos abrir queda a un clic.
- Rendimiento: el estado de git usa un solo proceso por proyecto (antes cuatro) y ya no se consulta al desplegar el dock ni en cada edición; las consultas pesadas no traban la interfaz; el dock hace menos trabajo mientras está abierto.

## [1.1.1] - 2026-10-30

- «Tus datos»: la versión instalada y la de desarrollo comparten los datos; copia automática diaria (se guardan 30); carpeta de datos a elección, por ejemplo de OneDrive o Google Drive para tenerlos en la nube; si el archivo cambia desde afuera, CodeHub recarga.

## [1.1.0] - 2026-10-30

- Pestaña «Notas» en cada proyecto: notas con fecha de creación y credenciales (usuario, clave o token, dirección) guardadas cifradas con tu usuario de Windows.
- Dock en tres secciones: «Ahora» (abiertos), «Tareas» (con tareas abiertas, primero los que tienen algo en curso) y «Otros», que se puede plegar.
- Atajos globales: Ctrl+Alt+1…9 trae al frente el grupo abierto número N; Ctrl+Alt+0 vuelve al que estaba antes.
- Panel del grupo abierto: «Traer al frente» como acción principal y «Cerrar» para cerrar todas sus ventanas.
- Anotar una tarea nueva desde el panel del dock, sin abrir la app.
- Avisos en pantalla cuando Claude Code termina o pide permiso: arriba o abajo al centro, con sonido, sin robar el foco; un clic trae al frente el proyecto. Se configuran en «Avisos de Claude Code».

## [1.0.0] - 2026-10-28

Primera versión estable.

- Grupos de proyectos con categorías (Trabajo, Personal), abrir un grupo completo o un proyecto con sus acciones.
- Modo trabajo: dock oculto en el borde o barra fija que reserva su espacio, con acciones rápidas por grupo.
- Avisos de Claude Code (trabajando, necesita atención, terminó) en cada grupo.
- Disposición de ventanas general o por grupo, y «traer al frente» las ventanas de un grupo activo.
- Tablero de tareas por proyecto con carga masiva.
- Ícono en la bandeja, iniciar con Windows, una sola copia abierta, guardado seguro y logs.
- Actualizaciones automáticas.
