import { IsEmail, IsOptional, IsString } from 'class-validator'

export class DirectoryMoveDto {
  @IsString()
  @IsOptional()
  parentId?: string

  /** @deprecated Ignored by the server; the caller's email is read from the JWT. */
  @IsString()
  @IsEmail()
  @IsOptional()
  email?: string

  constructor(partial: Partial<DirectoryMoveDto>) {
    Object.assign(this, partial)
  }
}
