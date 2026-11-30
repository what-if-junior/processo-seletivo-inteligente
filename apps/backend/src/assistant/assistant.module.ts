import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AssistantInteracao } from './entities/assistant-interacao.entity';
import { AssistantIngestao } from './entities/assistant-ingestao.entity';
import { AssistantWebhookLog } from './entities/assistant-webhook-log.entity';
import { Edital } from '../editais/entities/edital.entity';
import { EditalArquivo } from '../editais/entities/edital-arquivo.entity';
import { Candidatura } from '../candidaturas/entities/candidatura.entity';
import { User } from '../user/entities/user.entity';
import { Curso } from '../cursos/entities/curso.entity';
import { CronogramaEtapa } from '../cronograma/entities/cronograma-etapa.entity';
import { HubModule } from '../hub/hub.module';
import { AssistantService } from './assistant.service';
import { AssistantDocumentosService } from './assistant-documentos.service';
import { AssistantController } from './assistant.controller';
import { N8nWebhookClient } from './n8n-webhook.client';
import { N8nConfigCheckService } from './n8n-config-check.service';
import { AssistantPagina } from './entities/assistant-pagina.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AssistantInteracao,
      AssistantIngestao,
      AssistantWebhookLog,
      AssistantPagina,
      Edital,
      EditalArquivo,
      Candidatura,
      User,
      // `AssistantDocumentosService` monta os documentos de curso a partir das
      // tabelas, e o flush de edital lê o cronograma — os dois repositórios
      // precisam estar registrados aqui (`autoLoadEntities` só enxerga o que
      // passa por `forFeature`).
      Curso,
      CronogramaEtapa,
    ]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET_TO_SIGN'),
        signOptions: { expiresIn: '1h' },
      }),
    }),
    HubModule,
  ],
  controllers: [AssistantController],
  providers: [
    AssistantService,
    AssistantDocumentosService,
    N8nWebhookClient,
    N8nConfigCheckService,
  ],
  exports: [AssistantService],
})
export class AssistantModule {}
