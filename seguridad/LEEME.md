# Seguridad del CRM — cómo está armada

**Idea:** el código del CRM es público (GitHub Pages), así que nada secreto vive en él. Quien protege los datos son las **reglas de Firestore/Storage** y las **cuentas de Firebase Auth** del personal.

## Archivos
- `firestore.rules` y `storage.rules` — las reglas. Solo entran las 8 cuentas del personal (`<nombre>@troncoso-crm.com`). Nómina, empleados y préstamos: solo Director y Gerencia.
- `cuentas.py` — crea las cuentas con un PIN al azar (se imprime una sola vez, no se guarda).
- `pruebas/` — 738 pruebas contra el emulador. Correr: `cd seguridad/pruebas && npm install && npm test` (necesita Java y `firebase-tools`; en Mac con Homebrew: `export JAVA_HOME=/opt/homebrew/opt/openjdk PATH=/opt/homebrew/opt/openjdk/bin:$PATH` antes de correrlas).
- `firebase.json` — configuración del emulador.
- `encuesta-troncoso.patch` — el cambio que hay que aplicar al repo `encuesta-troncoso` (`git apply`): la página usa `encuestas_respondidas/{folio}` y ya no lee la colección de evaluaciones.

## Dos accesos SIN cuenta (a propósito)
1. **Encuesta del cliente** (`encuesta-troncoso`): solo puede *crear* una evaluación y preguntar por UN folio (`encuestas_respondidas/{folio}`). No puede leer ni listar nada.
2. **Link de WhatsApp para aprobar fondeos**: abre UN fondeo por su id (20 caracteres al azar) y lo cierra una sola vez como aprobado/rechazado. No puede buscar por folio ni cambiar montos.

## Instalar (fuera de horario)
1. Firebase Console → Authentication → Método de acceso → activar **Correo electrónico/contraseña**.
2. `python3 seguridad/cuentas.py crear todas --contactos <archivo-con-teléfonos.json>` → anota los 8 PIN (no subir ese archivo a git). Formato del archivo: `{"josemanuel":"52...","viridiana":"52...","francisco":"52...","agustin":"52...","carlos":"52..."}`.
3. Subir el CRM y la encuesta (`encuesta-troncoso`) a GitHub; esperar 1–2 min a que GitHub Pages publique.
4. Probar que cada quien entra con su PIN.
5. Publicar reglas: Firestore → Reglas (pegar `firestore.rules`) y Storage → Reglas (pegar `storage.rules`) → Publicar.
6. Verificar: sin sesión y con sesión anónima las lecturas dan 403.
7. Opcional, un día después: desactivar el proveedor *Anónimo* en Authentication y quitar `signInAnonymously` de la encuesta y del link de fondeos.

## Registro de turnos (entrada y salida del personal)
- Colección `registro_turnos`. Lo usan Ivette, Erika, Francisco, Agustín Lara y Carlos J. Escobar desde el botón verde del encabezado; Director y Gerencia lo revisan en la pestaña **🕐 Turnos** (filtros, Excel/CSV e impresión).
- Las reglas lo hacen un registro de control: cada quien crea SU entrada y la cierra una sola vez; **nadie lo edita ni lo borra, ni Dirección**. La hora que cuenta es la del servidor de Google, no la del celular.
- **Hay que publicar las reglas ANTES (o al mismo tiempo) que el CRM nuevo**: Firestore → Reglas → pegar `firestore.rules` → Publicar. Si el CRM sale antes, al entrar esas 5 personas verán el aviso "el registro de turnos aún no está activado".
- Si alguien olvida cerrar, al otro día declara su hora de salida y queda marcado como "salida declarada". No hay forma de corregir un turno ya guardado: es a propósito.
- Se engancha con lo que ya hacían: al **enviar el corte** (Cerrar mi turno de Ivette y Erika) se cierra su turno registrado; al **iniciar y finalizar el turno de Flota** (Francisco, Agustín, Carlos) se abre y se cierra el suyo. En "Observaciones" queda anotado por qué se cerró. Los datos del vehículo siguen aparte, en `kilometraje`.

## Teléfonos de la empresa (cada operador entra solo desde SU teléfono autorizado)
- Colección `dispositivos_empresa`. Francisco, Agustín Lara y Carlos J. Escobar solo pueden entrar al CRM y registrar su turno desde el teléfono de la empresa que Director o Gerencia les asignaron a ellos. Con un teléfono personal, o con el de otro operador, al teclear su PIN les sale el aviso y se cierra su sesión.
- **Cómo se autoriza (uno por uno, desde el propio teléfono):** abrir el CRM en ESE teléfono (en el mismo navegador o ícono que usará el operador), entrar como Director o Gerencia → pestaña **🕐 Turnos** → tarjeta **📱 Teléfonos de la empresa** → elegir de qué operador es → **Autorizar este teléfono**. No se puede autorizar un teléfono desde otro aparato: cada teléfono se reconoce por un id que guarda su propio navegador (`localStorage`, clave `troncoso_dispositivo_id`).
- En la lista se reasigna el operador de un teléfono, se revoca y se reactiva (no se borran: queda historial con quién y cuándo). Un teléfono autorizado antes de ligarlos a operadores sale marcado "⚠️ Sin operador": hay que asignarlo ahí.
- **Número de línea (opcional):** al autorizar, o después con "➕ agregar número / ✏️ cambiar" en la lista, se anota el número del teléfono (10 dígitos; el campo es `linea`). Es solo para que Dirección reconozca cuál es cuál y aparece en las observaciones del visor; **el candado no lo usa** (una página web no puede leer el número real de la línea).
- **Reglas (`firestore.rules`):** el turno de un operador solo se crea con `dispositivoId` de un teléfono **activo y asignado a él** y con `ubicacion` válida (`lat`, `lng`, `precisionM`, `ms`). El cierre del turno no pide ninguna de las dos. El CRM además revisa al entrar y cada 2 minutos al volver a la pantalla; sin señal no saca a nadie.
- **Ubicación:** al iniciar turno, el teléfono del operador toma su ubicación (GPS) y se guarda en el turno. Sin permiso de ubicación no se registra la entrada (aparece "Falta tu ubicación" con Reintentar). Dirección fija **una vez, desde un teléfono y estando en el patio,** la ubicación del negocio (Turnos → 📍 Ubicación del negocio, colección `config_negocio`, solo Director/Gerencia). Con ella, el visor y el Excel marcan `⚠️ FUERA DEL NEGOCIO` cuando el turno inició a más de 300 m (menos la imprecisión del GPS). Es una marca informativa: no bloquea el turno. **Avisar a los operadores** que su ubicación se guarda al iniciar el turno.
- **Orden de salida (importante):** 1) publicar las reglas, 2) subir el CRM, 3) autorizar los teléfonos de la empresa **antes** de que los operadores vuelvan a entrar y fijar la ubicación del negocio. Sin ningún teléfono autorizado los operadores no pueden entrar (a propósito). Con las reglas viejas, al entrar ven "Falta activar el candado de teléfonos en Firebase".
- Límites honestos: una página web no puede leer el número de la línea ni el IMEI; identifica un navegador al que se le dio permiso, no el aparato. Borrar los datos del navegador o abrirlo en modo privado quita el id y hay que autorizar otra vez; en iPhone el ícono de pantalla de inicio y Safari NO comparten datos. La ubicación la manda el teléfono (una persona técnica podría falsearla) y el teléfono de la empresa puede llevarse a casa: por eso la marca ⚠️ es para que Dirección la revise. Las reglas obligan teléfono y ubicación solo para el **turno**; el resto de pantallas (Flota, pedidos) las cierra el CRM, no Firebase.

## Regresar atrás
Firebase Console → Firestore → Reglas → **Historial** → restaurar la versión anterior (igual en Storage). El CRM nuevo sigue funcionando con las reglas viejas.

## PIN olvidado
Borrar el usuario en Authentication → Users y correr `python3 seguridad/cuentas.py crear <nombre>` (genera un PIN nuevo). Cada quien puede cambiar el suyo con el botón de la llave (arriba, junto a Salir).

## Qué no cubre
- Un compañero con cuenta ve lo de todos (salvo nómina/empleados/préstamos/razones fiscales). Restringir más por rol es una fase 2.
- La historia de Git conserva datos viejos (PINs ya cambiados, CLABEs y teléfonos). Purgarla requiere reescribir el historial.
