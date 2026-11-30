import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CandidaturasService } from './candidaturas.service';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateCandidaturaDto } from './dto/create-candidatura.dto';
import { UpdateAdminCandidaturaDto } from './dto/update-admin-candidatura.dto';
import { UpdateTipoVagaDto } from '../socioeconomico/dto/socioeconomico.dto';
import { SocioeconomicoService } from '../socioeconomico/socioeconomico.service';

@ApiTags('candidaturas')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
@Controller('candidaturas')
export class CandidaturasController {
  constructor(
    private readonly candidaturasService: CandidaturasService,
    private readonly socioeconomicoService: SocioeconomicoService,
  ) {}

  @Get()
  @ApiQuery({
    name: 'usuario',
    required: false,
    description: 'Filtra candidaturas pelo id do usuário (PWA Inscrições)',
  })
  @ApiQuery({
    name: 'protocolo',
    required: false,
    description: 'Localiza candidatura pelo protocolo exato (admin REQ-2.5)',
  })
  @ApiOperation({
    summary:
      'Lista candidaturas; opcional ?usuario= ou ?protocolo= (requer JWT)',
  })
  async findAll(
    @Req() req: Request,
    @Query('usuario') usuario?: string,
    @Query('protocolo') protocolo?: string,
  ) {
    const user = req.user as { sub?: number; role?: string } | undefined;
    const isGestor = user?.role === 'gestor';
    if (protocolo != null && protocolo !== '') {
      if (!isGestor) {
        throw new ForbiddenException(
          'Acesso restrito a gestores (papel não autorizado)',
        );
      }
      const found = await this.candidaturasService.findByProtocolo(protocolo);
      return found ? [found] : [];
    }
    if (usuario != null && usuario !== '') {
      const idAlvo = Number(usuario);
      // Guarda de posse (IDOR): o filtro por usuário é liberado apenas para o
      // próprio candidato ou para gestores. Sem isto, qualquer JWT válido lê as
      // inscrições de qualquer CPF passando `?usuario=<id>`.
      const isSelf =
        Number.isFinite(idAlvo) && Number(user?.sub) === idAlvo;
      if (!isGestor && !isSelf) {
        throw new ForbiddenException(
          'Acesso restrito ao próprio usuário ou a gestores (papel não autorizado)',
        );
      }
      return this.candidaturasService.findByUsuario(idAlvo);
    }
    if (!isGestor) {
      throw new ForbiddenException(
        'Acesso restrito a gestores (papel não autorizado)',
      );
    }
    return this.candidaturasService.findAll();
  }

  @Get(':id/socioeconomico')
  @Roles('gestor')
  @ApiOperation({
    summary:
      'Resposta socioeconómica ativa + arquivadas (REQ-2.3); incompleto sob regra B',
  })
  getSocioeconomico(@Param('id', ParseIntPipe) id: number) {
    return this.socioeconomicoService.findByCandidatura(id);
  }

  @Get(':id/comprovante.pdf')
  @Header('Content-Type', 'application/pdf')
  @ApiOperation({
    summary:
      'Baixa comprovante PDF com protocolo e QR de validação (REQ-2.5)',
  })
  async downloadComprovante(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StreamableFile> {
    const { buffer, filename } =
      await this.candidaturasService.getComprovantePdf(id);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
    });
  }

  @Get(':id')
  @Roles('gestor')
  @ApiOperation({
    summary:
      'Detalha uma candidatura com documentos, etapas, recursos e socio (requer JWT)',
  })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.candidaturasService.findOne(id);
  }

  @Post()
  @ApiOperation({
    summary:
      'Cria candidatura; protocolo + socio BAIXA_RENDA + menor (REQ-2.2 / 2.3 / 2.4 / 2.5)',
  })
  create(@Body() createCandidaturaDto: CreateCandidaturaDto) {
    return this.candidaturasService.create(createCandidaturaDto);
  }

  @Patch(':id/tipo-vaga')
  @ApiOperation({
    summary:
      'Troca cota/tipo_vaga; arquiva respostas socioeconómicas anteriores (REQ-2.3)',
  })
  updateTipoVaga(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTipoVagaDto,
  ) {
    return this.candidaturasService.updateTipoVaga(id, dto);
  }

  @Patch(':id/cancelar')
  @ApiOperation({
    summary:
      'Cancela inscrição → cancelada; só na janela efetiva de Inscrição (REQ-2.2)',
  })
  cancel(@Param('id', ParseIntPipe) id: number) {
    return this.candidaturasService.cancel(id);
  }

  @Patch(':id')
  @Roles('gestor')
  @ApiOperation({
    summary:
      'Atualiza status e/ou observações administrativas (W27 homologação)',
  })
  updateAdmin(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAdminCandidaturaDto,
  ) {
    return this.candidaturasService.updateAdmin(id, dto);
  }
}
