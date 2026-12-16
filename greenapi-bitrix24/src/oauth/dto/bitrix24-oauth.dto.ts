import { IsOptional, IsString, ValidateNested } from "class-validator";
import { Type } from "class-transformer";

export class Bitrix24InstallAuthDto {
	@IsOptional()
	@IsString()
	access_token?: string;

	@IsOptional()
	@IsString()
	refresh_token?: string;

	@IsOptional()
	@IsString()
	expires_in?: string;

	@IsOptional()
	@IsString()
	domain?: string;

	@IsOptional()
	@IsString()
	application_token?: string;

	@IsOptional()
	@IsString()
	member_id?: string;

	@IsOptional()
	@IsString()
	status?: string;
}

export class Bitrix24InstallDto {
	@IsOptional()
	@IsString()
	AUTH_ID?: string;

	@IsOptional()
	@IsString()
	AUTH_EXPIRES?: string;

	@IsOptional()
	@IsString()
	REFRESH_ID?: string;

	@IsOptional()
	@IsString()
	member_id?: string;

	@IsOptional()
	@IsString()
	status?: string;

	@IsOptional()
	@IsString()
	PLACEMENT?: string;

	@IsOptional()
	@IsString()
	PLACEMENT_OPTIONS?: string;

	@IsOptional()
	@IsString()
	event?: string;

	@IsOptional()
	@ValidateNested()
	@Type(() => Bitrix24InstallAuthDto)
	auth?: Bitrix24InstallAuthDto;
}
