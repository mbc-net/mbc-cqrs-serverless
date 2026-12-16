import { IsOptional, IsString } from 'class-validator'

export class DirectoryCopyDto {
  @IsString()
  path: string

  @IsString()
  @IsOptional()
  parentId?: string

  /** @deprecated Ignored by the server; the caller's email is read from the JWT. */
  @IsString()
  @IsOptional()
  email?: string

  constructor(partial: Partial<DirectoryCopyDto>) {
    Object.assign(this, partial)
  }
}
