<script setup>
import { ref, reactive, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { useAuth } from '@/composables/useAuth'
import { useAlbumStore } from '@/stores/albumStore'

const { perfil } = useAuth()
const albumStore = useAlbumStore()

const fase = ref('seleccion')
const canvasRef = ref(null)
const arenaRef = ref(null)
const esPantallaCompleta = ref(false)
const guardandoResultado = ref(false)
const resultadoAcreditado = ref(null)
const errorMinijuego = ref(null)
const slotActivo = ref(null)

const DURACION_PARTIDO = 120
const ANCHO_ARCO_BASE = 240
const MAX_PELOTAS = 5
const INTERVALO_NUEVA_PELOTA = 15

const PUNTOS_GOL_NORMAL = 25
const PUNTOS_GOL_DORADO = 45
const PUNTOS_GOL_CONTRA = 25
const COSTO_INVOCACION_MED = 50
const COSTO_INVOCACION_DEL = 100

const ROLES = [
  {
    key: 'arquero',
    label: 'Arquero',
    palabrasClave: ['arquero', 'portero', 'guardameta', 'arq'],
    desc: 'Ataja automáticamente frente a tu arco.'
  },
  {
    key: 'defensor',
    label: 'Defensor',
    palabrasClave: ['defensor', 'defensa', 'lateral', 'central', 'def'],
    desc: 'Control manual con dedo / mouse o Flechas (A / D).'
  },
  {
    key: 'mediocampista',
    label: 'Mediocampista',
    palabrasClave: ['mediocampista', 'medio', 'volante', 'centrocampista', 'med'],
    desc: `Invocación al llegar a ${COSTO_INVOCACION_MED} pts (12s).`
  },
  {
    key: 'delantero',
    label: 'Delantero',
    palabrasClave: ['delantero', 'atacante', 'extremo', 'punta', 'del'],
    desc: `Invocación al llegar a ${COSTO_INVOCACION_DEL} pts (12s).`
  }
]

const formacion = reactive({
  arquero: null,
  defensor: null,
  mediocampista: null,
  delantero: null
})

const figuritasObtenidas = computed(() =>
  (albumStore.figuritasProcesadas || [])
    .filter((f) => Number(f.cantidad || 0) >= 1)
    .sort((a, b) => Number(a.numero) - Number(b.numero))
)

const formacionCompleta = computed(() =>
  Boolean(formacion.arquero && formacion.defensor && formacion.mediocampista && formacion.delantero)
)

function normalizarTexto(texto) {
  return String(texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
}

function coincidePosicion(figurita, palabrasClave) {
  const pos = normalizarTexto(figurita.posicion)
  return palabrasClave.some((palabra) => pos.includes(palabra))
}

function obtenerCandidatasParaSlot(rol) {
  const idsUsados = new Set(
    Object.entries(formacion)
      .filter(([key, fig]) => key !== rol.key && fig)
      .map(([, fig]) => String(fig.id))
  )

  return figuritasObtenidas.value
    .filter((f) => !idsUsados.has(String(f.id)) && coincidePosicion(f, rol.palabrasClave))
    .sort((a, b) => Number(a.numero) - Number(b.numero))
}

function seleccionarJugador(rolKey, figurita) {
  formacion[rolKey] = figurita
  slotActivo.value = null
}

function limpiarFormacion() {
  formacion.arquero = null
  formacion.defensor = null
  formacion.mediocampista = null
  formacion.delantero = null
  slotActivo.value = null
}

function autocompletarFormacion() {
  limpiarFormacion()
  const usados = new Set()

  for (const rol of ROLES) {
    const disponibles = figuritasObtenidas.value.filter(
      (f) => !usados.has(String(f.id)) && coincidePosicion(f, rol.palabrasClave)
    )
    const ideal = disponibles.find((c) => c.es_especial) || disponibles[0] || null

    if (ideal) {
      formacion[rol.key] = ideal
      usados.add(String(ideal.id))
    }
  }
}

onMounted(async () => {
  limpiarFormacion()
  document.addEventListener('fullscreenchange', sincronizarEstadoFullscreen)
  if (perfil.value?.id) {
    if (albumStore.busqueda !== undefined) albumStore.busqueda = ''
    if (albumStore.filtroPais !== undefined) albumStore.filtroPais = ''
    if (albumStore.filtroEstado !== undefined) albumStore.filtroEstado = 'todos'

    await albumStore.cargarDatosAlbum(perfil.value.id)
    await albumStore.cargarEstadoMinijuego(perfil.value.id)
  }
})

// =========================================================================
// MOTOR DEL PARTIDO EN CANVAS (120s + TÁCTIL 1 DEDO + PANTALLA COMPLETA)
// =========================================================================
const ANCHO = 680
const ALTO = 640

const hud = reactive({
  tiempoRestante: DURACION_PARTIDO,
  puntaje: 0,
  golesFavor: 0,
  golesContra: 0,
  pelotasEnCancha: 1,
  defensorRivalActivo: false,
  medioActivo: 0,
  medioCooldown: 0,
  delanteroActivo: 0,
  delanteroCooldown: 0,
  especialActivo: { arquero: 0, defensor: 0, mediocampista: 0, delantero: 0 },
  especialCooldown: { arquero: 0, defensor: 0, mediocampista: 0, delantero: 0 },
  eventoBanner: '',
  historialGoles: []
})

const teclas = { izquierda: false, derecha: false }
let arrastreMouseActivo = false
let animFrameId = null
let ultimoTimestamp = 0
let bannerTimeout = null
let contadorEventosGol = 0

const estadoJuego = {
  pelotas: [],
  oleadasGeneradas: 0,
  defensorRivalLanzado: false,
  defensor: { x: ANCHO / 2 - 60, y: ALTO - 82, w: 120, h: 15, speed: 560 },
  arquero: { x: ANCHO / 2 - 35, y: ALTO - 28, w: 70, h: 13, dir: 1, speed: 240 },
  arqueroRival: { x: ANCHO / 2 - 35, y: 24, w: 70, h: 13, dir: -1, speed: 250 },
  defensorRival: { x: ANCHO / 2 - 45, y: 78, w: 90, h: 14, dir: 1, speed: 260 },
  medio: { x: ANCHO / 2 - 55, y: ALTO * 0.56, w: 110, h: 13, dir: 1, speed: 310 },
  delantero: { x: ANCHO / 2 - 50, y: ALTO * 0.26, w: 100, h: 13, dir: -1, speed: 340 }
}

// =========================================================================
// CONTROL TÁCTIL (1 DEDO) Y PANTALLA COMPLETA
// =========================================================================
function moverDefensorAPosicionPantalla(clientX) {
  const canvas = canvasRef.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  if (!rect.width) return

  // Escala la coordenada X táctil/mouse al ancho interno del canvas (680px)
  const xEnCanvas = ((clientX - rect.left) / rect.width) * ANCHO
  const nuevaX = xEnCanvas - estadoJuego.defensor.w / 2
  estadoJuego.defensor.x = Math.max(
    10,
    Math.min(ANCHO - estadoJuego.defensor.w - 10, nuevaX)
  )
}

function manejarTouchStart(e) {
  if (e.touches && e.touches.length > 0) {
    moverDefensorAPosicionPantalla(e.touches[0].clientX)
  }
}

function manejarTouchMove(e) {
  if (e.touches && e.touches.length > 0) {
    moverDefensorAPosicionPantalla(e.touches[0].clientX)
  }
}

function manejarMouseDown(e) {
  arrastreMouseActivo = true
  moverDefensorAPosicionPantalla(e.clientX)
}

function manejarMouseMove(e) {
  if (!arrastreMouseActivo) return
  moverDefensorAPosicionPantalla(e.clientX)
}

function manejarMouseUp() {
  arrastreMouseActivo = false
}

function sincronizarEstadoFullscreen() {
  if (document.fullscreenElement) {
    esPantallaCompleta.value = true
  }
}

async function alternarPantallaCompleta() {
  const nuevoEstado = !esPantallaCompleta.value
  esPantallaCompleta.value = nuevoEstado

  try {
    if (nuevoEstado && arenaRef.value?.requestFullscreen && !document.fullscreenElement) {
      await arenaRef.value.requestFullscreen()
    } else if (!nuevoEstado && document.fullscreenElement) {
      await document.exitFullscreen()
    }
  } catch {
    // En iOS/Safari donde requestFullscreen no está soportado,
    // el modo CSS (.minijuego-arena-fullscreen) cubre toda la pantalla igual.
  }
}

function obtenerAnchoArcoAmigo() {
  const extraPelotas = Math.max(0, estadoJuego.pelotas.length - 1)
  return Math.min(380, ANCHO_ARCO_BASE + extraPelotas * 28)
}

function obtenerAnchoArcoRival() {
  const extraPelotas = Math.max(0, estadoJuego.pelotas.length - 1)
  return Math.max(135, ANCHO_ARCO_BASE - extraPelotas * 22)
}

function mostrarEvento(texto) {
  hud.eventoBanner = texto
  clearTimeout(bannerTimeout)
  bannerTimeout = setTimeout(() => {
    hud.eventoBanner = ''
  }, 2400)
}

function registrarGolEnHistorial(tipo, descripcion, deltaPuntos) {
  contadorEventosGol += 1
  const segundoPartido = Math.max(0, Math.round(DURACION_PARTIDO - hud.tiempoRestante))
  hud.historialGoles.unshift({
    id: contadorEventosGol,
    segundo: `${segundoPartido}s`,
    tipo,
    descripcion,
    deltaTexto: deltaPuntos > 0 ? `+${deltaPuntos} pts` : `${deltaPuntos} pts`,
    marcador: `${hud.golesFavor} - ${hud.golesContra}`
  })
}

function crearPelota(haciaArriba = true, esDorada = false) {
  const angulo = Math.random() * 0.85 - 0.425
  const velocidadBase = esDorada ? 330 : 290
  return {
    x: ANCHO / 2 + (Math.random() * 60 - 30),
    y: ALTO / 2,
    vx: Math.sin(angulo) * velocidadBase,
    vy: (haciaArriba ? -1 : 1) * Math.cos(angulo) * velocidadBase,
    r: 10,
    esDorada,
    velocidadBase,
    tiempoEnCancha: 0
  }
}

function reposicionarPelota(pelota, haciaArriba = true) {
  const angulo = Math.random() * 0.85 - 0.425
  pelota.tiempoEnCancha = 0
  pelota.x = ANCHO / 2
  pelota.y = ALTO / 2
  pelota.vx = Math.sin(angulo) * pelota.velocidadBase
  pelota.vy = (haciaArriba ? -1 : 1) * Math.cos(angulo) * pelota.velocidadBase
}

function activarInvocacion(rol) {
  if (rol === 'mediocampista') {
    if (hud.puntaje < COSTO_INVOCACION_MED || hud.medioActivo > 0 || hud.medioCooldown > 0) return
    hud.medioActivo = 12
    mostrarEvento(`Entra ${formacion.mediocampista?.nombre_jugador} al mediocampo.`)
  } else if (rol === 'delantero') {
    if (hud.puntaje < COSTO_INVOCACION_DEL || hud.delanteroActivo > 0 || hud.delanteroCooldown > 0) return
    hud.delanteroActivo = 12
    mostrarEvento(`Entra ${formacion.delantero?.nombre_jugador} al ataque.`)
  }
}

function activarPoderEspecial(rol) {
  const carta = formacion[rol]
  if (!carta?.es_especial) return
  if (hud.especialActivo[rol] > 0 || hud.especialCooldown[rol] > 0) return

  hud.especialActivo[rol] = 6

  if (rol === 'arquero') {
    mostrarEvento('Muralla Especial: Arco propio blindado.')
  } else if (rol === 'defensor') {
    mostrarEvento('Barrida Titanio: Defensor ampliado.')
  } else if (rol === 'mediocampista') {
    for (const p of estadoJuego.pelotas) {
      const dx = ANCHO / 2 - p.x
      const dy = 10 - p.y
      const dist = Math.hypot(dx, dy) || 1
      const velActual = Math.max(440, Math.hypot(p.vx, p.vy))
      p.vx = (dx / dist) * velActual
      p.vy = (dy / dist) * velActual
    }
    mostrarEvento('Pase Teledirigido: Todas las pelotas al área rival.')
  } else if (rol === 'delantero') {
    for (const p of estadoJuego.pelotas) {
      const objetivoX = ANCHO / 2 + (Math.random() * 80 - 40)
      const dx = objetivoX - p.x
      const dy = 0 - p.y
      const dist = Math.hypot(dx, dy) || 1
      const velActual = Math.max(510, Math.hypot(p.vx, p.vy))
      p.vx = (dx / dist) * velActual
      p.vy = (dy / dist) * velActual
    }
    mostrarEvento('Remate Especial imparable hacia el arco rival.')
  }
}

function manejarKeyDown(e) {
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
    e.preventDefault()
    teclas.izquierda = true
  }
  if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
    e.preventDefault()
    teclas.derecha = true
  }
  if (e.key === 'Escape' && esPantallaCompleta.value) {
    alternarPantallaCompleta()
  }
}

function manejarKeyUp(e) {
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') teclas.izquierda = false
  if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') teclas.derecha = false
}

async function iniciarPartido() {
  if (!formacionCompleta.value) return
  errorMinijuego.value = null
  resultadoAcreditado.value = null

  hud.tiempoRestante = DURACION_PARTIDO
  hud.puntaje = 0
  hud.golesFavor = 0
  hud.golesContra = 0
  hud.pelotasEnCancha = 1
  hud.defensorRivalActivo = false
  hud.medioActivo = 0
  hud.medioCooldown = 0
  hud.delanteroActivo = 0
  hud.delanteroCooldown = 0
  hud.eventoBanner = ''
  hud.historialGoles = []
  contadorEventosGol = 0

  for (const r of ['arquero', 'defensor', 'mediocampista', 'delantero']) {
    hud.especialActivo[r] = 0
    hud.especialCooldown[r] = 0
  }

  estadoJuego.oleadasGeneradas = 0
  estadoJuego.defensorRivalLanzado = false
  estadoJuego.pelotas = [crearPelota(true, false)]
  estadoJuego.defensor.x = ANCHO / 2 - 60
  estadoJuego.defensorRival.x = ANCHO / 2 - 45

  fase.value = 'jugando'
  await nextTick()

  window.addEventListener('keydown', manejarKeyDown)
  window.addEventListener('keyup', manejarKeyUp)
  window.addEventListener('mouseup', manejarMouseUp)
  ultimoTimestamp = performance.now()
  animFrameId = requestAnimationFrame(loopJuego)
}

function colisionRectPelota(rect, pelota) {
  const closestX = Math.max(rect.x, Math.min(pelota.x, rect.x + rect.w))
  const closestY = Math.max(rect.y, Math.min(pelota.y, rect.y + rect.h))
  const dx = pelota.x - closestX
  const dy = pelota.y - closestY
  return dx * dx + dy * dy <= pelota.r * pelota.r
}

function reboteEnJugador(rect, pelota, haciaArriba) {
  const centroJugador = rect.x + rect.w / 2
  const impactoRelativo = (pelota.x - centroJugador) / (rect.w / 2)
  const angulo = Math.max(-1, Math.min(1, impactoRelativo)) * (Math.PI / 3)
  const velocidadActual = Math.hypot(pelota.vx, pelota.vy)

  pelota.vx = Math.sin(angulo) * velocidadActual
  pelota.vy = (haciaArriba ? -1 : 1) * Math.cos(angulo) * velocidadActual

  if (haciaArriba) {
    pelota.y = rect.y - pelota.r - 1
  } else {
    pelota.y = rect.y + rect.h + pelota.r + 1
  }
}

function actualizarFisicas(dt) {
  hud.tiempoRestante = Math.max(0, hud.tiempoRestante - dt)
  const tiempoTranscurrido = DURACION_PARTIDO - hud.tiempoRestante

  const oleadasEsperadas = Math.min(
    MAX_PELOTAS - 1,
    Math.floor(tiempoTranscurrido / INTERVALO_NUEVA_PELOTA)
  )
  if (oleadasEsperadas > estadoJuego.oleadasGeneradas && hud.tiempoRestante > 0) {
    estadoJuego.oleadasGeneradas = oleadasEsperadas
    const totalPelotas = oleadasEsperadas + 1
    const esDorada = totalPelotas % 3 === 0
    estadoJuego.pelotas.push(crearPelota(oleadasEsperadas % 2 === 1, esDorada))
    hud.pelotasEnCancha = estadoJuego.pelotas.length

    mostrarEvento(
      esDorada
        ? `Pelota Dorada #${totalPelotas} en cancha (+${PUNTOS_GOL_DORADO} pts por gol).`
        : `Pelota #${totalPelotas} en cancha. Arcos ajustados.`
    )
  }

  if (!estadoJuego.defensorRivalLanzado && hud.tiempoRestante <= 60) {
    estadoJuego.defensorRivalLanzado = true
    hud.defensorRivalActivo = true
    mostrarEvento('Últimos 60s: Entra un Defensor Rival.')
  }

  if (hud.medioActivo > 0) {
    hud.medioActivo = Math.max(0, hud.medioActivo - dt)
    if (hud.medioActivo === 0) hud.medioCooldown = 15
  } else if (hud.medioCooldown > 0) {
    hud.medioCooldown = Math.max(0, hud.medioCooldown - dt)
  }

  if (hud.delanteroActivo > 0) {
    hud.delanteroActivo = Math.max(0, hud.delanteroActivo - dt)
    if (hud.delanteroActivo === 0) hud.delanteroCooldown = 15
  } else if (hud.delanteroCooldown > 0) {
    hud.delanteroCooldown = Math.max(0, hud.delanteroCooldown - dt)
  }

  for (const r of ['arquero', 'defensor', 'mediocampista', 'delantero']) {
    if (hud.especialActivo[r] > 0) {
      hud.especialActivo[r] = Math.max(0, hud.especialActivo[r] - dt)
      if (hud.especialActivo[r] === 0) hud.especialCooldown[r] = 15
    } else if (hud.especialCooldown[r] > 0) {
      hud.especialCooldown[r] = Math.max(0, hud.especialCooldown[r] - dt)
    }
  }

  const anchoArcoRival = obtenerAnchoArcoRival()
  const arcoRivalMinX = (ANCHO - anchoArcoRival) / 2
  const arcoRivalMaxX = arcoRivalMinX + anchoArcoRival

  const anchoArcoAmigo = obtenerAnchoArcoAmigo()
  const arcoAmigoMinX = (ANCHO - anchoArcoAmigo) / 2
  const arcoAmigoMaxX = arcoAmigoMinX + anchoArcoAmigo

  estadoJuego.defensor.w = hud.especialActivo.defensor > 0 ? 195 : 120
  estadoJuego.arquero.w = hud.especialActivo.arquero > 0
    ? Math.round(anchoArcoAmigo * 0.65)
    : 70

  if (teclas.izquierda) estadoJuego.defensor.x -= estadoJuego.defensor.speed * dt
  if (teclas.derecha) estadoJuego.defensor.x += estadoJuego.defensor.speed * dt
  estadoJuego.defensor.x = Math.max(10, Math.min(ANCHO - estadoJuego.defensor.w - 10, estadoJuego.defensor.x))

  estadoJuego.arquero.x += estadoJuego.arquero.dir * estadoJuego.arquero.speed * dt
  if (estadoJuego.arquero.x <= arcoAmigoMinX) {
    estadoJuego.arquero.x = arcoAmigoMinX
    estadoJuego.arquero.dir = 1
  } else if (estadoJuego.arquero.x + estadoJuego.arquero.w >= arcoAmigoMaxX) {
    estadoJuego.arquero.x = Math.max(arcoAmigoMinX, arcoAmigoMaxX - estadoJuego.arquero.w)
    estadoJuego.arquero.dir = -1
  }

  estadoJuego.arqueroRival.w = Math.max(48, Math.round(anchoArcoRival * 0.35))
  estadoJuego.arqueroRival.x += estadoJuego.arqueroRival.dir * estadoJuego.arqueroRival.speed * dt
  if (estadoJuego.arqueroRival.x <= arcoRivalMinX) {
    estadoJuego.arqueroRival.x = arcoRivalMinX
    estadoJuego.arqueroRival.dir = 1
  } else if (estadoJuego.arqueroRival.x + estadoJuego.arqueroRival.w >= arcoRivalMaxX) {
    estadoJuego.arqueroRival.x = Math.max(arcoRivalMinX, arcoRivalMaxX - estadoJuego.arqueroRival.w)
    estadoJuego.arqueroRival.dir = -1
  }

  if (hud.defensorRivalActivo) {
    estadoJuego.defensorRival.x += estadoJuego.defensorRival.dir * estadoJuego.defensorRival.speed * dt
    if (estadoJuego.defensorRival.x <= 40) {
      estadoJuego.defensorRival.x = 40
      estadoJuego.defensorRival.dir = 1
    } else if (estadoJuego.defensorRival.x + estadoJuego.defensorRival.w >= ANCHO - 40) {
      estadoJuego.defensorRival.x = ANCHO - 40 - estadoJuego.defensorRival.w
      estadoJuego.defensorRival.dir = -1
    }
  }

  if (hud.medioActivo > 0) {
    estadoJuego.medio.x += estadoJuego.medio.dir * estadoJuego.medio.speed * dt
    if (estadoJuego.medio.x <= 30 || estadoJuego.medio.x + estadoJuego.medio.w >= ANCHO - 30) {
      estadoJuego.medio.dir *= -1
    }
  }

  if (hud.delanteroActivo > 0) {
    estadoJuego.delantero.x += estadoJuego.delantero.dir * estadoJuego.delantero.speed * dt
    if (estadoJuego.delantero.x <= 50 || estadoJuego.delantero.x + estadoJuego.delantero.w >= ANCHO - 50) {
      estadoJuego.delantero.dir *= -1
    }
  }

  for (const p of estadoJuego.pelotas) {
    p.tiempoEnCancha += dt
    const velocidadObjetivo = p.velocidadBase + p.tiempoEnCancha * 14
    const velocidadActual = Math.hypot(p.vx, p.vy) || 1
    const escala = velocidadObjetivo / velocidadActual
    p.vx *= escala
    p.vy *= escala

    const desplazamientoFrame = velocidadObjetivo * dt
    const subPasos = Math.max(1, Math.ceil(desplazamientoFrame / 6))
    const subDt = dt / subPasos

    for (let paso = 0; paso < subPasos; paso++) {
      p.x += p.vx * subDt
      p.y += p.vy * subDt

      if (p.x - p.r <= 10) {
        p.x = 10 + p.r
        p.vx = Math.abs(p.vx)
      } else if (p.x + p.r >= ANCHO - 10) {
        p.x = ANCHO - 10 - p.r
        p.vx = -Math.abs(p.vx)
      }

      if (p.vy > 0 && colisionRectPelota(estadoJuego.defensor, p)) {
        reboteEnJugador(estadoJuego.defensor, p, true)
      }
      if (p.vy > 0 && colisionRectPelota(estadoJuego.arquero, p)) {
        reboteEnJugador(estadoJuego.arquero, p, true)
      }
      if (hud.medioActivo > 0 && p.vy > 0 && colisionRectPelota(estadoJuego.medio, p)) {
        reboteEnJugador(estadoJuego.medio, p, true)
      }
      if (hud.delanteroActivo > 0 && p.vy > 0 && colisionRectPelota(estadoJuego.delantero, p)) {
        reboteEnJugador(estadoJuego.delantero, p, true)
      }

      if (p.vy < 0 && colisionRectPelota(estadoJuego.arqueroRival, p)) {
        reboteEnJugador(estadoJuego.arqueroRival, p, false)
      }
      if (hud.defensorRivalActivo && p.vy < 0 && colisionRectPelota(estadoJuego.defensorRival, p)) {
        reboteEnJugador(estadoJuego.defensorRival, p, false)
      }

      if (p.y - p.r <= 10) {
        if (p.x >= arcoRivalMinX && p.x <= arcoRivalMaxX) {
          const puntosGol = p.esDorada ? PUNTOS_GOL_DORADO : PUNTOS_GOL_NORMAL
          hud.golesFavor += 1
          hud.puntaje += puntosGol
          registrarGolEnHistorial(
            p.esDorada ? 'dorado' : 'favor',
            p.esDorada ? 'Gol dorado a favor' : 'Gol a favor',
            puntosGol
          )
          reposicionarPelota(p, false)
          break
        } else {
          p.y = 10 + p.r
          p.vy = Math.abs(p.vy)
        }
      } else if (p.y + p.r >= ALTO - 10) {
        if (p.x >= arcoAmigoMinX && p.x <= arcoAmigoMaxX) {
          hud.golesContra += 1
          hud.puntaje = Math.max(0, hud.puntaje - PUNTOS_GOL_CONTRA)
          registrarGolEnHistorial('contra', 'Gol rival', -PUNTOS_GOL_CONTRA)
          reposicionarPelota(p, true)
          break
        } else {
          p.y = ALTO - 10 - p.r
          p.vy = -Math.abs(p.vy)
        }
      }
    }
  }
}

function dibujarCancha() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')

  ctx.fillStyle = '#163832'
  ctx.fillRect(0, 0, ANCHO, ALTO)

  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)'
  for (let y = 0; y < ALTO; y += 64) {
    ctx.fillRect(0, y, ANCHO, 32)
  }

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)'
  ctx.lineWidth = 2
  ctx.strokeRect(10, 10, ANCHO - 20, ALTO - 20)

  ctx.beginPath()
  ctx.moveTo(10, ALTO / 2)
  ctx.lineTo(ANCHO - 10, ALTO / 2)
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(ANCHO / 2, ALTO / 2, 65, 0, Math.PI * 2)
  ctx.stroke()

  // Zona táctil sutil en el área baja para guiar el arrastre con el dedo
  ctx.fillStyle = 'rgba(112, 169, 161, 0.08)'
  ctx.fillRect(12, ALTO - 115, ANCHO - 24, 103)

  const anchoArcoRival = obtenerAnchoArcoRival()
  const arcoRivalX = (ANCHO - anchoArcoRival) / 2
  ctx.fillStyle = 'rgba(217, 83, 79, 0.6)'
  ctx.fillRect(arcoRivalX, 2, anchoArcoRival, 9)

  const anchoArcoAmigo = obtenerAnchoArcoAmigo()
  const arcoAmigoX = (ANCHO - anchoArcoAmigo) / 2
  ctx.fillStyle = 'rgba(0, 229, 255, 0.6)'
  ctx.fillRect(arcoAmigoX, ALTO - 11, anchoArcoAmigo, 9)

  const dibujarBarra = (rect, color, etiqueta) => {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 6)
    ctx.fill()

    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 11px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(etiqueta, rect.x + rect.w / 2, rect.y - 5)
  }

  dibujarBarra(estadoJuego.arqueroRival, '#d9534f', 'ARQ RIVAL')

  if (hud.defensorRivalActivo) {
    dibujarBarra(estadoJuego.defensorRival, '#e67e22', 'DEF RIVAL')
  }

  dibujarBarra(
    estadoJuego.arquero,
    hud.especialActivo.arquero > 0 ? '#ffd700' : '#40798c',
    `ARQ: ${formacion.arquero?.nombre_jugador?.split(' ').pop() || 'ARQ'}`
  )
  dibujarBarra(
    estadoJuego.defensor,
    hud.especialActivo.defensor > 0 ? '#ffd700' : '#70a9a1',
    `DEF: ${formacion.defensor?.nombre_jugador?.split(' ').pop() || 'DEF'}`
  )

  if (hud.medioActivo > 0) {
    dibujarBarra(estadoJuego.medio, '#00e5ff', `MED (${Math.ceil(hud.medioActivo)}s)`)
  }

  if (hud.delanteroActivo > 0) {
    dibujarBarra(estadoJuego.delantero, '#00ff66', `DEL (${Math.ceil(hud.delanteroActivo)}s)`)
  }

  for (const p of estadoJuego.pelotas) {
    const acelerada = p.tiempoEnCancha > 8
    const hiperVeloz = p.tiempoEnCancha > 18
    ctx.fillStyle = p.esDorada ? '#ffd700' : hiperVeloz ? '#ff7043' : acelerada ? '#ffedd5' : '#ffffff'
    ctx.beginPath()
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = p.esDorada ? '#ff8c00' : acelerada ? '#ff5722' : '#0f1c20'
    ctx.lineWidth = acelerada ? 2.5 : 2
    ctx.stroke()
  }
}

function loopJuego(timestamp) {
  const dt = Math.min(0.05, (timestamp - ultimoTimestamp) / 1000)
  ultimoTimestamp = timestamp

  actualizarFisicas(dt)
  dibujarCancha()

  if (hud.tiempoRestante <= 0) {
    finalizarPartido()
    return
  }

  animFrameId = requestAnimationFrame(loopJuego)
}

async function finalizarPartido() {
  detenerLoop()
  if (document.fullscreenElement) {
    try {
      await document.exitFullscreen()
    } catch {
      // Ignorar si ya salió de pantalla completa
    }
  }
  esPantallaCompleta.value = false
  fase.value = 'finalizado'
  guardandoResultado.value = true
  try {
    resultadoAcreditado.value = await albumStore.registrarResultadoMinijuego(hud.puntaje)
  } catch (err) {
    errorMinijuego.value =
      err.response?.data?.message || err.message || 'No se pudieron acreditar los puntos del partido.'
  } finally {
    guardandoResultado.value = false
  }
}

function detenerLoop() {
  if (animFrameId) {
    cancelAnimationFrame(animFrameId)
    animFrameId = null
  }
  window.removeEventListener('keydown', manejarKeyDown)
  window.removeEventListener('keyup', manejarKeyUp)
  window.removeEventListener('mouseup', manejarMouseUp)
}

onUnmounted(() => {
  detenerLoop()
  clearTimeout(bannerTimeout)
  document.removeEventListener('fullscreenchange', sincronizarEstadoFullscreen)
})
</script>

<template>
  <div class="user-layout">
    <div class="header-banner">
      <h1>Desafío Táctico Mundialista</h1>
      <div class="crafteo-saldo-badge">
        <span>Puntos de Crafteo:</span>
        <strong>{{ albumStore.puntosCrafteo }} pts</strong>
      </div>
    </div>

    <main class="main-content-inner">
      <div class="card-dashboard-main minijuego-info-bar">
        <div>
          <strong>Recompensa del partido (120s):</strong> Cada <strong>10 pts</strong> suman
          <strong>+1 Punto de Crafteo</strong>. Solo los goles modifican el marcador (+{{ PUNTOS_GOL_NORMAL }} pts gol normal, +{{ PUNTOS_GOL_DORADO }} pts gol dorado, -{{ PUNTOS_GOL_CONTRA }} pts gol en contra).
        </div>
        <span class="badge-stock-intercambio">
          <template v-if="albumStore.estadoMinijuego.ilimitado">
            Modo Pruebas: Recompensas ilimitadas
          </template>
          <template v-else>
            Cupo hoy: {{ albumStore.estadoMinijuego.ganadosHoy }} / {{ albumStore.estadoMinijuego.topeDiario }} pts
          </template>
        </span>
      </div>

      <div v-if="errorMinijuego" class="alert-error-box">
        <p>{{ errorMinijuego }}</p>
        <button type="button" class="btn btn-secondary btn-sm" @click="errorMinijuego = null">Cerrar</button>
      </div>

      <!-- FASE 1: SELECCIÓN DE FORMACIÓN -->
      <section v-if="fase === 'seleccion'" class="card-dashboard-main">
        <div class="ia-dashboard-header">
          <div>
            <h2>Armá tu Equipo Titular ({{ figuritasObtenidas.length }} figuritas obtenidas)</h2>
            <p class="text-muted">
              Hacé clic en cada puesto para elegir una figurita de tu álbum según su posición. Las cartas <strong>Especiales</strong> tienen poderes activos.
            </p>
          </div>
          <div style="display: flex; gap: 0.5rem;">
            <button
              v-if="formacion.arquero || formacion.defensor || formacion.mediocampista || formacion.delantero"
              type="button"
              class="btn btn-secondary"
              @click="limpiarFormacion"
            >
              Limpiar
            </button>
            <button
              v-if="figuritasObtenidas.length >= 4"
              type="button"
              class="btn btn-secondary"
              @click="autocompletarFormacion"
            >
              Autocompletar
            </button>
          </div>
        </div>

        <div v-if="figuritasObtenidas.length < 4" class="empty-message">
          <p>
            Necesitás tener al menos <strong>4 figuritas obtenidas</strong> en tu álbum para saltar a la cancha
            (actualmente tenés {{ figuritasObtenidas.length }}).
          </p>
          <router-link to="/mi-album" class="btn btn-primary">Ir a abrir sobres</router-link>
        </div>

        <template v-else>
          <div class="minijuego-formacion-grid" style="align-items: start;">
            <div
              v-for="rol in ROLES"
              :key="rol.key"
              class="minijuego-slot-card"
              style="align-self: start;"
            >
              <div class="card-header">
                <span class="numero">{{ rol.label }}</span>
                <span v-if="formacion[rol.key]?.es_especial" class="badge-especial">Especial</span>
              </div>

              <button
                type="button"
                class="btn btn-secondary btn-full"
                style="text-align: left;"
                @click="slotActivo = slotActivo === rol.key ? null : rol.key"
              >
                <span v-if="formacion[rol.key]">
                  #{{ formacion[rol.key].numero }} {{ formacion[rol.key].nombre_jugador }}
                </span>
                <span v-else>
                  -- Seleccione un {{ rol.label.toLowerCase() }} --
                </span>
              </button>

              <div v-if="formacion[rol.key]" class="minijuego-slot-preview">
                <img
                  v-if="formacion[rol.key].imagen_url"
                  :src="formacion[rol.key].imagen_url"
                  :alt="formacion[rol.key].nombre_jugador"
                  class="minijuego-slot-avatar"
                />
                <div>
                  <strong>{{ formacion[rol.key].nombre_jugador }}</strong>
                  <div class="text-muted" style="font-size: 0.8rem;">
                    {{ formacion[rol.key].pais }} - {{ formacion[rol.key].posicion }}
                  </div>
                </div>
              </div>

              <div
                v-if="slotActivo === rol.key"
                style="max-height: 210px; overflow-y: auto; display: flex; flex-direction: column; gap: 0.35rem; border: 1px solid var(--color-border); border-radius: 6px; padding: 0.4rem; background: var(--color-bg-card);"
              >
                <p
                  v-if="obtenerCandidatasParaSlot(rol).length === 0"
                  class="text-muted"
                  style="font-size: 0.85rem; margin: 0.25rem;"
                >
                  No tenés figuritas obtenidas en la posición {{ rol.label }}.
                </p>

                <button
                  v-for="fig in obtenerCandidatasParaSlot(rol)"
                  :key="fig.id"
                  type="button"
                  class="btn btn-sm"
                  style="text-align: left; background: var(--color-bg-main); color: var(--color-text-light);"
                  @click="seleccionarJugador(rol.key, fig)"
                >
                  #{{ fig.numero }} {{ fig.nombre_jugador }} ({{ fig.pais }}) {{ fig.es_especial ? '[Especial]' : '' }}
                </button>
              </div>

              <p class="posicion">{{ rol.desc }}</p>
            </div>
          </div>

          <div class="dashboard-actions">
            <button
              type="button"
              class="btn btn-primary btn-lg"
              :disabled="!formacionCompleta"
              @click="iniciarPartido"
            >
              Jugar Partido (120s)
            </button>
          </div>
        </template>
      </section>

      <!-- FASE 2: PARTIDO EN VIVO (CON PANTALLA COMPLETA Y CONTROL TÁCTIL) -->
      <section
        v-else-if="fase === 'jugando'"
        ref="arenaRef"
        class="minijuego-arena"
        :class="{ 'minijuego-arena-fullscreen': esPantallaCompleta }"
      >
        <div class="minijuego-canvas-wrapper">
          <div class="minijuego-marcador" style="flex-wrap: wrap; gap: 0.5rem;">
            <span>Tiempo: {{ Math.ceil(hud.tiempoRestante) }}s</span>
            <span>Marcador: {{ hud.golesFavor }} - {{ hud.golesContra }}</span>
            <span>Pelotas: {{ hud.pelotasEnCancha }} / {{ MAX_PELOTAS }}</span>
            <span class="numero">Puntos: {{ hud.puntaje }} pts</span>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              @click="alternarPantallaCompleta"
            >
              {{ esPantallaCompleta ? 'Salir Pantalla Completa' : 'Pantalla Completa' }}
            </button>
          </div>

          <canvas
            ref="canvasRef"
            :width="ANCHO"
            :height="ALTO"
            class="minijuego-canvas minijuego-canvas-touch"
            @touchstart.prevent="manejarTouchStart"
            @touchmove.prevent="manejarTouchMove"
            @mousedown="manejarMouseDown"
            @mousemove="manejarMouseMove"
          ></canvas>

          <p class="text-muted text-center" style="margin-top: 0.4rem; font-size: 0.85rem;">
            En celular: deslizá el dedo en la cancha. En PC: <strong>Flechas / A - D</strong> o arrastrá con el mouse.
          </p>
        </div>

        <aside class="minijuego-panel-tactico">
          <h3>Invocaciones</h3>

          <button
            type="button"
            class="btn btn-sm btn-full"
            :class="hud.puntaje >= COSTO_INVOCACION_MED && hud.medioActivo === 0 && hud.medioCooldown === 0 ? 'btn-ia-activo' : 'btn-secondary'"
            :disabled="hud.puntaje < COSTO_INVOCACION_MED || hud.medioActivo > 0 || hud.medioCooldown > 0"
            @click="activarInvocacion('mediocampista')"
          >
            <template v-if="hud.medioActivo > 0">MED activo ({{ Math.ceil(hud.medioActivo) }}s)</template>
            <template v-else-if="hud.medioCooldown > 0">Recarga MED ({{ Math.ceil(hud.medioCooldown) }}s)</template>
            <template v-else-if="hud.puntaje < COSTO_INVOCACION_MED">MED ({{ COSTO_INVOCACION_MED }} pts)</template>
            <template v-else>Invocar: {{ formacion.mediocampista?.nombre_jugador }}</template>
          </button>

          <button
            type="button"
            class="btn btn-sm btn-full"
            :class="hud.puntaje >= COSTO_INVOCACION_DEL && hud.delanteroActivo === 0 && hud.delanteroCooldown === 0 ? 'btn-ia-activo' : 'btn-secondary'"
            :disabled="hud.puntaje < COSTO_INVOCACION_DEL || hud.delanteroActivo > 0 || hud.delanteroCooldown > 0"
            @click="activarInvocacion('delantero')"
          >
            <template v-if="hud.delanteroActivo > 0">DEL activo ({{ Math.ceil(hud.delanteroActivo) }}s)</template>
            <template v-else-if="hud.delanteroCooldown > 0">Recarga DEL ({{ Math.ceil(hud.delanteroCooldown) }}s)</template>
            <template v-else-if="hud.puntaje < COSTO_INVOCACION_DEL">DEL ({{ COSTO_INVOCACION_DEL }} pts)</template>
            <template v-else>Invocar: {{ formacion.delantero?.nombre_jugador }}</template>
          </button>

          <hr style="border-color: var(--color-border); margin: 0.35rem 0;" />
          <h3>Especiales</h3>

          <template v-for="rol in ROLES" :key="rol.key">
            <button
              v-if="formacion[rol.key]?.es_especial"
              type="button"
              class="btn btn-warning btn-sm btn-full"
              :disabled="hud.especialActivo[rol.key] > 0 || hud.especialCooldown[rol.key] > 0"
              @click="activarPoderEspecial(rol.key)"
            >
              <template v-if="hud.especialActivo[rol.key] > 0">
                {{ rol.label }} activo ({{ Math.ceil(hud.especialActivo[rol.key]) }}s)
              </template>
              <template v-else-if="hud.especialCooldown[rol.key] > 0">
                Recarga {{ rol.label }} ({{ Math.ceil(hud.especialCooldown[rol.key]) }}s)
              </template>
              <template v-else>
                Poder: {{ formacion[rol.key].nombre_jugador }}
              </template>
            </button>
          </template>

          <p
            v-if="!ROLES.some((r) => formacion[r.key]?.es_especial)"
            class="text-muted"
            style="font-size: 0.8rem;"
          >
            Sin cartas Especiales en esta formación.
          </p>

          <div
            v-if="hud.eventoBanner"
            style="margin-top: 0.5rem; padding: 0.5rem; border-radius: 6px; border: 1px solid var(--color-border); background: var(--color-bg-main); color: var(--color-text-light); font-size: 0.8rem;"
          >
            {{ hud.eventoBanner }}
          </div>

          <hr style="border-color: var(--color-border); margin: 0.5rem 0;" />
          <h3>Historial de Goles</h3>

          <div
            style="max-height: 220px; overflow-y: auto; display: flex; flex-direction: column; gap: 0.4rem;"
          >
            <p
              v-if="hud.historialGoles.length === 0"
              class="text-muted"
              style="font-size: 0.8rem; margin: 0;"
            >
              Aún no se convirtieron goles en el partido.
            </p>

            <div
              v-for="gol in hud.historialGoles"
              :key="gol.id"
              :style="{
                padding: '0.45rem 0.6rem',
                borderRadius: '6px',
                border: gol.tipo === 'contra'
                  ? '1px solid rgba(217, 83, 79, 0.55)'
                  : gol.tipo === 'dorado'
                    ? '1px solid rgba(255, 215, 0, 0.6)'
                    : '1px solid rgba(112, 169, 161, 0.55)',
                background: gol.tipo === 'contra'
                  ? 'rgba(217, 83, 79, 0.14)'
                  : gol.tipo === 'dorado'
                    ? 'rgba(255, 215, 0, 0.14)'
                    : 'rgba(112, 169, 161, 0.14)',
                fontSize: '0.82rem'
              }"
            >
              <div style="display: flex; justify-content: space-between; font-weight: 700;">
                <span>[{{ gol.segundo }}] {{ gol.descripcion }}</span>
                <span
                  :style="{
                    color: gol.tipo === 'contra' ? '#f28b82' : gol.tipo === 'dorado' ? '#ffd700' : '#81c995'
                  }"
                >
                  {{ gol.deltaTexto }}
                </span>
              </div>
              <div class="text-muted" style="font-size: 0.75rem; margin-top: 0.15rem;">
                Marcador parcial: {{ gol.marcador }}
              </div>
            </div>
          </div>
        </aside>
      </section>

      <!-- FASE 3: FINAL DEL PARTIDO -->
      <section v-else class="card-dashboard-main text-center">
        <h2>Final del Partido</h2>
        <p class="metric-number" style="margin: 1rem 0;">{{ hud.puntaje }} puntos</p>
        <p class="progress-text">
          Resultado: <strong>{{ hud.golesFavor }}</strong> a favor — <strong>{{ hud.golesContra }}</strong> en contra
        </p>

        <p v-if="guardandoResultado" class="text-muted">Acreditando puntos de crafteo...</p>

        <div v-else-if="resultadoAcreditado" class="ia-dashboard-resultado" style="max-width: 480px; margin: 1.25rem auto;">
          <p>
            Ganaste <strong>+{{ resultadoAcreditado.puntos_otorgados }} Puntos de Crafteo</strong>
          </p>
          <p>
            Nuevo saldo disponible: <strong>{{ resultadoAcreditado.nuevo_saldo_crafteo }} pts</strong>
          </p>
        </div>

        <div class="dashboard-actions" style="gap: 1rem;">
          <button type="button" class="btn btn-primary" @click="iniciarPartido">
            Volver a Jugar
          </button>
          <button type="button" class="btn btn-secondary" @click="fase = 'seleccion'">
            Cambiar Formación
          </button>
          <router-link to="/crafteo" class="btn btn-warning">
            Ir a Mesa de Crafteo
          </router-link>
        </div>
      </section>
    </main>
  </div>
</template>