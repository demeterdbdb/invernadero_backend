import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

// Mantiene despiertos Render y Supabase en el plan gratuito.
//
// - Render (free) duerme el servicio tras ~15 min sin peticiones ENTRANTES.
//   Por eso el ping va a la URL pública (RENDER_EXTERNAL_URL), no a localhost:
//   la petición sale y vuelve a entrar por el proxy de Render y cuenta como tráfico.
// - Supabase (free) pausa el proyecto tras ~7 días sin actividad. /health hace
//   una consulta real a la BD, así que cada ping también cuenta para Supabase.
//
// Variables:
//   RENDER_EXTERNAL_URL  la define Render automáticamente (no hay que crearla).
//   KEEP_ALIVE_URL       opcional: otra URL base a la que hacer ping.
//   KEEP_ALIVE_MIN       minutos entre pings (por defecto 10; debe ser < 15).
//   KEEP_ALIVE=false     lo desactiva.
// En local no existe RENDER_EXTERNAL_URL, así que no hace nada.
@Injectable()
export class KeepAliveService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(KeepAliveService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly config: ConfigService) {}

  onApplicationBootstrap() {
    if (this.config.get<string>('KEEP_ALIVE', 'true') === 'false') return;

    const base = this.config.get<string>('KEEP_ALIVE_URL') ?? this.config.get<string>('RENDER_EXTERNAL_URL');
    if (!base) {
      this.logger.log('Keep-alive inactivo (no hay RENDER_EXTERNAL_URL ni KEEP_ALIVE_URL)');
      return;
    }

    const minutos = Math.min(Math.max(Number(this.config.get<string>('KEEP_ALIVE_MIN', '10')) || 10, 1), 14);
    const url = `${base.replace(/\/+$/, '')}/health`;
    this.logger.log(`Keep-alive activo: ping a ${url} cada ${minutos} min`);

    this.timer = setInterval(() => void this.ping(url), minutos * 60_000);
    // No impide que el proceso termine al redesplegar.
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async ping(url: string) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (r.ok) this.logger.debug(`Ping OK (${r.status})`);
      else this.logger.warn(`Ping respondió ${r.status}`);
    } catch (e) {
      this.logger.warn(`Ping falló: ${(e as Error).message}`);
    }
  }
}
