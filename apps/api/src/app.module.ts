import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { GuardSesion } from "./comun/auth.js";
import { Eventos } from "./comun/eventos.js";
import { AuthController, EquipoController, TiendaController } from "./tiendas/tiendas.controller.js";
import { CatalogoController } from "./catalogo/catalogo.controller.js";
import { CatalogoService } from "./catalogo/catalogo.service.js";
import { ConectoresService } from "./catalogo/conectores.service.js";
import { Canales } from "./mensajeria/canales.js";
import { Colas } from "./mensajeria/colas.js";
import { CanalController, SimuladorController, WebhookController } from "./mensajeria/mensajeria.controller.js";
import { Notificaciones } from "./mensajeria/notificaciones.js";
import { Procesador } from "./mensajeria/procesador.js";
import { BandejaController } from "./bandeja/bandeja.controller.js";

@Module({
  controllers: [
    AuthController,
    TiendaController,
    EquipoController,
    CatalogoController,
    WebhookController,
    CanalController,
    SimuladorController,
    BandejaController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: GuardSesion },
    Eventos,
    CatalogoService,
    ConectoresService,
    Canales,
    Notificaciones,
    Procesador,
    Colas,
  ],
})
export class AppModule {}
