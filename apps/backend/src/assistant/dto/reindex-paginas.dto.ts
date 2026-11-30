import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class ReindexPaginasDto {
  @ApiPropertyOptional({
    description:
      'Reenvia todos os documentos, mesmo com o `conteudo_hash` em dia. Use depois de trocar o modelo de embeddings.',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}
