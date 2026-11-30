import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Candidatura } from './entities/candidatura.entity';
import { CandidaturasService } from './candidaturas.service';
import { CandidaturasController } from './candidaturas.controller';
import { MeInscricoesController } from './me-inscricoes.controller';
import { MeInscricoesService } from './me-inscricoes.service';
import { Oferta } from '../ofertas/entities/oferta.entity';
import { User } from '../user/entities/user.entity';
import { CronogramaEtapa } from '../cronograma/entities/cronograma-etapa.entity';
import { CronogramaModule } from '../cronograma/cronograma.module';
import { DocumentosModule } from '../documentos/documentos.module';
import { SocioeconomicoModule } from '../socioeconomico/socioeconomico.module';

@Module({
  imports: [
    ConfigModule,
    // `CronogramaEtapa` entra direto: `MeInscricoesService` lê as etapas do
    // edital sem passar pelo `CronogramaService`, que puxaria um ciclo
    // (Assistant → Candidaturas → Cronograma → Assistant).
    TypeOrmModule.forFeature([Candidatura, Oferta, User, CronogramaEtapa]),
    CronogramaModule,
    DocumentosModule,
    SocioeconomicoModule,
  ],
  controllers: [CandidaturasController, MeInscricoesController],
  providers: [CandidaturasService, MeInscricoesService],
  exports: [CandidaturasService],
})
export class CandidaturasModule {}
