import { IsOptional, IsString } from 'class-validator'

export class GenUploadFileDto {
  @IsString()
  filename: string

  /** @deprecated Ignored by the endpoint; the tenant comes from the JWT. */
  @IsOptional()
  @IsString()
  tenant?: string

  @IsString()
  path: string
}
