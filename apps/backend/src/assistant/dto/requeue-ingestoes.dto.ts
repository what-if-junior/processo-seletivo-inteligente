import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsInt, IsOptional } from 'class-validator';

export class RequeueIngestoesDto {
  @ApiPropertyOptional({
    type: [Number],
    description:
      'Ids de `AssistantIngestoes` a reenfileirar. Omitido, reenfileira todas as linhas em `erro`.',
    example: [12, 13],
  })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  ids?: number[];
}
