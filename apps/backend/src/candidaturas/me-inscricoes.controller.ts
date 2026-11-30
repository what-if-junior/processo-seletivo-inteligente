import { Controller, Get, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { MeInscricoesService } from './me-inscricoes.service';

type JwtUser = { sub: number };

/**
 * Inscrições do próprio candidato, com os fatos que o assistente precisa para
 * responder "quais são os meus próximos passos".
 *
 * Escopo pelo JWT (`req.user.sub`), nunca por parâmetro — é o mesmo dado que o
 * filtro `?usuario=` de `GET /candidaturas` expunha antes da guarda de posse.
 */
@ApiTags('me-inscricoes')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
@Controller('me/inscricoes')
export class MeInscricoesController {
  constructor(private readonly service: MeInscricoesService) {}

  private userId(req: Request): number {
    const user = req.user as JwtUser | undefined;
    return Number(user?.sub);
  }

  @Get('vigentes')
  @ApiOperation({
    summary:
      'Inscrições vigentes do usuário autenticado: status, janelas do cronograma, documentos pendentes e próximos passos (JWT)',
  })
  listarVigentes(@Req() req: Request) {
    return this.service.listarVigentes(this.userId(req));
  }
}
