import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Documento } from './entities/documento.entity';
import { DocumentoAuditoria } from './entities/documento-auditoria.entity';
import { MotivoHomologacaoDocumento } from './entities/motivo-homologacao-documento.entity';
import { DocumentosService } from './documentos.service';
import { DocumentosController } from './documentos.controller';
import { PpiAnalysisService } from './ppi-analysis.service';
import { Candidatura } from '../candidaturas/entities/candidatura.entity';
import { CronogramaModule } from '../cronograma/cronograma.module';
import { TipoDocumento } from '../tipos-documento/entities/tipo-documento.entity';
import { TiposDocumentoBaseModule } from '../tipos-documento-base/tipos-documento-base.module';
import { NotificacoesModule } from '../notificacoes/notificacoes.module';
import { ConfiguracaoEntregaDocumental } from '../entrega-documental/entities/configuracao-entrega-documental.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Documento,
      DocumentoAuditoria,
      MotivoHomologacaoDocumento,
      Candidatura,
      TipoDocumento,
      ConfiguracaoEntregaDocumental,
    ]),
    CronogramaModule,
    TiposDocumentoBaseModule,
    NotificacoesModule,
  ],
  controllers: [DocumentosController],
  providers: [DocumentosService, PpiAnalysisService],
  exports: [DocumentosService],
})
export class DocumentosModule {}
