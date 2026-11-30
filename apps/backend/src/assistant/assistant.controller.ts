import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { AssistantService } from './assistant.service';
import { AssistantDocumentosService } from './assistant-documentos.service';
import { ChatDto } from './dto/chat.dto';
import { FeedbackDto } from './dto/feedback.dto';
import { ReindexPaginasDto } from './dto/reindex-paginas.dto';
import { RequeueIngestoesDto } from './dto/requeue-ingestoes.dto';

@ApiTags('assistant')
@Controller('assistant')
export class AssistantController {
  constructor(
    private readonly assistantService: AssistantService,
    private readonly documentosService: AssistantDocumentosService,
  ) {}

  @Public()
  @Post('chat')
  @ApiOperation({ summary: 'Envia mensagem ao assistente (n8n)' })
  chat(@Body() dto: ChatDto, @Req() req: { headers: Record<string, string> }) {
    const bearer = req.headers['authorization'] ?? null;
    return this.assistantService.chat(dto, bearer);
  }

  @Public()
  @Post('feedback')
  @ApiOperation({ summary: 'Registra feedback thumbs' })
  feedback(@Body() dto: FeedbackDto) {
    return this.assistantService.feedback(dto);
  }

  @Get('auditoria')
  @Roles('gestor')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
  @ApiOperation({ summary: 'Lista auditoria de interações' })
  auditoria() {
    return this.assistantService.listAuditoria();
  }

  @Get('ingestoes')
  @Roles('gestor')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
  @ApiOperation({ summary: 'Lista fila de ingestões RAG' })
  ingestoes() {
    return this.assistantService.listIngestoes();
  }

  @Get('status')
  @Roles('gestor')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
  @ApiOperation({
    summary:
      'Diagnóstico dos webhooks n8n (config + última chamada registrada)',
  })
  status() {
    return this.assistantService.status();
  }

  @Post('ingestoes/flush')
  @Roles('gestor')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
  @ApiOperation({ summary: 'Descarrega fila de ingestões para o n8n' })
  flush() {
    return this.assistantService.flushIngestoes();
  }

  @Post('ingestoes/requeue')
  @Roles('gestor')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
  @ApiOperation({
    summary:
      'Recoloca em `pendente` as ingestões que ficaram em `erro` (a fila não as retenta sozinha)',
  })
  requeue(@Body() dto: RequeueIngestoesDto) {
    return this.assistantService.requeueIngestoes(dto.ids);
  }

  @Post('ingestoes/reindex')
  @Roles('gestor')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
  @ApiQuery({
    name: 'publicado',
    required: false,
    type: Boolean,
    description: 'Limita o reindex aos editais publicados.',
  })
  @ApiOperation({
    summary:
      'Reenfileira a ingestão de todos os editais (não faz o flush; chame /ingestoes/flush depois)',
  })
  reindexEditais(@Query('publicado') publicado?: string) {
    return this.assistantService.enqueueReindexEditais({
      publicado: publicado === undefined ? undefined : publicado === 'true',
    });
  }

  @Post('paginas/reindex')
  @Roles('gestor')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'JWT ausente ou inválido' })
  @ApiOperation({
    summary:
      'Reindexa páginas do app, FAQ do hub e cursos; sem `force` envia só o que mudou',
  })
  reindexPaginas(@Body() dto: ReindexPaginasDto) {
    return this.documentosService.syncDocumentos({ force: dto.force ?? false });
  }
}
