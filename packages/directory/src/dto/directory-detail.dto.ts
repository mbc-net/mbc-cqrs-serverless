import { IsEmail, IsOptional, IsString } from 'class-validator'

export class DirectoryDetailDto {
  /** @deprecated Ignored by the server; the caller's email is read from the JWT. */
  @IsString()
  @IsEmail()
  @IsOptional()
  email?: string

  constructor(partial: Partial<DirectoryDetailDto>) {
    Object.assign(this, partial)
  }
}
