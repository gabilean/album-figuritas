import api from './api'

export const TOPE_DIARIO_MINIJUEGO = null

export const minijuegoService = {
  async acreditarRecompensa(puntajePartido) {
    const { data } = await api.post('/rpc/acreditar_recompensa_minijuego', {
      p_puntaje_partido: Math.max(0, Math.floor(Number(puntajePartido) || 0))
    })
    return data
  },

  async obtenerEstadoDiario(userId) {
    const { data } = await api.get('/profiles', {
      params: {
        id: `eq.${userId}`,
        select: 'puntos_minijuego_hoy,fecha_ultimo_minijuego'
      }
    })
    const perfil = data?.[0] || {}
    const hoyArg = new Date().toLocaleDateString('en-CA', {
      timeZone: 'America/Argentina/Buenos_Aires'
    })
    const ganadosHoy =
      perfil.fecha_ultimo_minijuego === hoyArg ? perfil.puntos_minijuego_hoy || 0 : 0

    return {
      ilimitado: TOPE_DIARIO_MINIJUEGO === null,
      ganadosHoy,
      topeDiario: TOPE_DIARIO_MINIJUEGO,
      restanteHoy:
        TOPE_DIARIO_MINIJUEGO === null ? null : Math.max(0, TOPE_DIARIO_MINIJUEGO - ganadosHoy)
    }
  }
}