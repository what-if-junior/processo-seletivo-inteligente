import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Oferta } from './entities/oferta.entity';
import { OfertasController } from './ofertas.controller';
import { OfertasService } from './ofertas.service';
import { CandidaturasModule } from '../candidaturas/candidaturas.module';
import { DistribuicaoCota } from '../distribuicao-cotas/entities/distribuicao-cota.entity';
import { AssistantModule } from '../assistant/assistant.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Oferta, DistribuicaoCota]),
    CandidaturasModule,
    // REQ-7.x: mutações de oferta reenfileiram a ingestão do edital.
    AssistantModule,
  ],
  controllers: [OfertasController],
  providers: [OfertasService],
  exports: [OfertasService],
})
export class OfertasModule {}
