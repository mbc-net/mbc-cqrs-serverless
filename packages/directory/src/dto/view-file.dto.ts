import { IsNotEmpty, IsOptional, IsString } from 'class-validator'

export class GenViewFileDto {
  /** Directory item id (`{pk}#{sk}`). The S3 key is read from this item. */
  @IsNotEmpty()
  @IsString()
  id: string

  /** @deprecated Ignored; the S3 key comes from the directory item. */
  @IsOptional()
  @IsString()
  key?: string

  @IsOptional()
  @IsString()
  filename?: string
}
