// Respuestas de error uniformes: { mensaje, detalle? }. Los errores inesperados no exponen detalles internos.
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Response } from "express";

@Catch()
export class ErroresFiltro implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;
    if (error instanceof HttpException) {
      const cuerpo = error.getResponse();
      const datos =
        typeof cuerpo === "string"
          ? { mensaje: cuerpo }
          : {
              mensaje: (cuerpo as { mensaje?: string; message?: string | string[] }).mensaje ??
                [(cuerpo as { message?: string | string[] }).message].flat().join(". "),
              detalle: (cuerpo as { detalle?: unknown }).detalle,
            };
      if ((error as { code?: string }).code === "LIMIT_FILE_SIZE") datos.mensaje = "El archivo es demasiado grande";
      return res.status(error.getStatus()).json(datos);
    }
    console.error(error);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ mensaje: "Ocurrió un error inesperado. Intenta de nuevo." });
  }
}
