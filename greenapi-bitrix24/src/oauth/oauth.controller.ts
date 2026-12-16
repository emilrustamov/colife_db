import { Controller, Post, Body, Res, HttpStatus, HttpException, Head, Query } from "@nestjs/common";
import { Response } from "express";
import { GreenApiLogger } from "@green-api/greenapi-integration";
import { Bitrix24InstallDto } from "./dto/bitrix24-oauth.dto";
import { BitrixInstallQuery } from "../types";
import { OauthService } from "./oauth.service";

@Controller("oauth")
export class OAuthController {
	private readonly logger = GreenApiLogger.getInstance(OAuthController.name);

	constructor(
		private readonly oauthService: OauthService,
	) {}

	@Head("install")
	async installHead(@Res() res: Response) {
		res.status(200).send();
	}

	@Post("bootstrap")
	async bootstrap(
		@Body() body: {
			domain?: string;
			access_token?: string;
			refresh_token?: string;
			expires_in?: string | number;
			application_token?: string;
		},
	) {
		const domain = body.domain;
		const accessToken = body.access_token;

		if (!domain || !accessToken) {
			throw new HttpException("Missing domain or access_token", HttpStatus.BAD_REQUEST);
		}

		try {
			await this.oauthService.ensurePortalInstall({
				domain,
				accessToken,
				refreshToken: body.refresh_token || "",
				expiresIn: body.expires_in,
				applicationToken: body.application_token,
			});
			return {success: true, message: "Connector registered"};
		} catch (error: any) {
			this.logger.error(`Bootstrap failed: ${error.message}`, error);
			throw new HttpException(error.message || "Bootstrap failed", HttpStatus.INTERNAL_SERVER_ERROR);
		}
	}

	@Post("install")
	async install(
		@Body() body: Bitrix24InstallDto,
		@Query() query: BitrixInstallQuery,
		@Res() res: Response,
	) {
		this.logger.info("Bitrix24 webhook received", body);

		if (body.PLACEMENT === "SETTING_CONNECTOR") {
			return this.handleConnectorSettings(body, res, query.LANG || "en");
		}

		const domain = query.DOMAIN || body.auth?.domain;
		const accessToken = body.AUTH_ID || body.auth?.access_token;
		const refreshToken = body.REFRESH_ID || body.auth?.refresh_token || "";
		const expiresIn = body.AUTH_EXPIRES || body.auth?.expires_in;
		const applicationToken = body.auth?.application_token || `temp_${Date.now()}`;

		if (!domain || !accessToken) {
			this.logger.error("Missing required OAuth parameters", {
				domain,
				hasAccessToken: !!accessToken,
				event: body.event,
				placement: body.PLACEMENT,
				bodyKeys: Object.keys(body || {}),
			});
			throw new HttpException("Missing required OAuth parameters", HttpStatus.BAD_REQUEST);
		}

		try {
			await this.oauthService.ensurePortalInstall({
				domain,
				accessToken,
				refreshToken,
				expiresIn,
				applicationToken,
			});

			res.setHeader("Content-Type", "text/html");
			res.setHeader("X-Frame-Options", "ALLOWALL");
			res.setHeader("Content-Security-Policy", "frame-ancestors *");

			const html = `<!DOCTYPE html>
			<html lang="en">
			<head>
				<title>Installation Success</title>
				<script src="//api.bitrix24.com/api/v1/"></script>
				<style>
					body {
						font-family: Arial, sans-serif;
						padding: 40px;
						background: #f8f9fa;
						margin: 0;
						text-align: center;
					}
					.container {
						max-width: 500px;
						margin: 0 auto;
						background: white;
						border-radius: 12px;
						padding: 40px;
						box-shadow: 0 4px 20px rgba(0,0,0,0.08);
					}
					.success {
						background: #d4edda;
						color: #155724;
						padding: 20px;
						border-radius: 8px;
						margin-bottom: 20px;
						font-weight: bold;
					}
					.instructions {
						color: #666;
						line-height: 1.6;
					}
				</style>
			</head>
			<body>
				<div class="container">
					<div class="success">
						✅ GREEN-API WhatsApp Integration Installed Successfully!
					</div>
				</div>
				<script>
					if (typeof BX24 !== 'undefined') {
						BX24.init(() => {
                            BX24.installFinish();
						});
					}
				</script>
			</body>
			</html>`;

			return res.status(201).send(html);

		} catch (error: any) {
			this.logger.error(`OAuth installation failed: ${error.message}`, error);
			res.setHeader("Content-Type", "text/html");
			res.setHeader("X-Frame-Options", "ALLOWALL");
			res.setHeader("Content-Security-Policy", "frame-ancestors *");

			const errorHtml = `<!DOCTYPE html>
			<html lang="en">
			<body style="font-family: Arial,serif; padding: 40px; text-align: center;">
				<div style="background: #f8d7da; color: #721c24; padding: 20px; border-radius: 8px;">
					❌ Installation Failed: ${error.message}
				</div>
			</body>
			</html>`;

			return res.status(500).send(errorHtml);
		}
	}

	private getConnectorTranslations(language: string) {
		const isRussian = language === "ru";

		return {
			title: isRussian ? "Настройки GREEN-API канала" : "GREEN-API Connector Settings",
			header: {
				title: isRussian ? "GREEN-API WhatsApp" : "GREEN-API WhatsApp Connector",
				subtitle: isRussian ? "Настройте ваш WhatsApp инстанс" : "Configure your WhatsApp instance",
				lineInfo: isRussian ? "Линия:" : "Line:",
			},
			form: {
				instanceId: {
					label: isRussian ? "ID Инстанса" : "Instance ID",
					placeholder: isRussian ? "Например, 7103190270" : "e.g., 7103190270",
					description: isRussian ? "Получите его в" : "Get from",
					linkText: isRussian ? "консоли GREEN-API" : "GREEN-API Console",
				},
				apiToken: {
					label: isRussian ? "API Токен" : "API Token",
					placeholder: isRussian ? "Ваш API токен" : "Your API Token",
					description: isRussian ? "Получите его в" : "Get from",
					linkText: isRussian ? "консоли GREEN-API" : "GREEN-API Console",
				},
				saveButton: isRussian ? "Сохранить настройки" : "Save Configuration",
			},
			messages: {
				fillAllFields: isRussian ? "Пожалуйста, заполните все поля" : "Please fill in all fields",
				invalidInstanceId: isRussian ? "ID инстанса должен содержать 10-12 цифр" : "Instance ID must be 10-12 digits",
				tokenTooShort: isRussian ? "API токен слишком короткий" : "API Token seems too short",
				configSaved: isRussian ? "✅ Настройки сохранены! Подождите около 2-х минут для применения настроек инстанса."
					: "✅ Configuration saved! Wait for around 2 minutes for instance settings to apply.",
				saveFailed: isRussian ? "❌ Ошибка:" : "❌ Error:",
				networkError: isRussian ? "❌ Ошибка сети" : "❌ Network error",
				failed: isRussian ? "Не удалось" : "Failed",
			},
		};
	}

	private handleConnectorSettings(body: Bitrix24InstallDto, res: Response, lang: string) {
		let placementOptions = {};
		try {
			if (body.PLACEMENT_OPTIONS) {
				placementOptions = JSON.parse(body.PLACEMENT_OPTIONS);
				this.logger.info("Parsed placement options:", placementOptions);
			}
		} catch (e) {
			this.logger.warn("Could not parse placement options:", e);
		}

		const languageId = lang || "en";
		const t = this.getConnectorTranslations(languageId);

		res.setHeader("Content-Type", "text/html");
		res.setHeader("X-Frame-Options", "ALLOWALL");
		res.setHeader("Content-Security-Policy", "frame-ancestors *");

		const html = `<!DOCTYPE html>
	<html lang="${languageId === "ru" ? "ru" : "en"}">
	<head>
		<title>${t.title}</title>
		<script src="//api.bitrix24.com/api/v1/"></script>
		<style>
			body { 
				font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
				padding: 20px;
				background: #f8f9fa;
				margin: 0;
			}
			.container {
				max-width: 500px;
				margin: 0 auto;
				background: white;
				border-radius: 12px;
				box-shadow: 0 4px 20px rgba(0,0,0,0.08);
				padding: 30px;
			}
			.header { text-align: center; margin-bottom: 30px; }
			.logo {
				width: 48px; height: 48px;
				background: linear-gradient(135deg, #25D366 0%, #128C7E 100%);
				border-radius: 12px; margin: 0 auto 15px;
				display: flex; align-items: center; justify-content: center;
				color: white; font-size: 24px;
			}
			h2 { color: #333; margin-bottom: 8px; }
			.subtitle { color: #666; font-size: 14px; }
			.form-group { margin-bottom: 24px; }
			label { 
				display: block; margin-bottom: 8px; 
				font-weight: 600; color: #333; font-size: 14px;
			}
			input[type="text"] { 
				width: 100%; padding: 14px 16px; 
				border: 2px solid #e0e0e0; border-radius: 8px;
				font-size: 15px; background: #fff;
				box-sizing: border-box;
			}
			input[type="text"]:focus {
				outline: none; border-color: #25D366;
				box-shadow: 0 0 0 3px rgba(37, 211, 102, 0.1);
			}
			button { 
				background: linear-gradient(135deg, #25D366 0%, #128C7E 100%);
				color: white; padding: 16px 24px; border: none;
				border-radius: 8px; cursor: pointer; font-size: 16px;
				font-weight: 600; width: 100%; margin-top: 10px;
				transition: all 0.3s ease; position: relative;
				display: flex;
				align-items: center;
				justify-content: center;
				min-height: 56px;
			}
			button:hover {
				background: linear-gradient(135deg, #128C7E 0%, #0f6b5c 100%);
				transform: translateY(-2px);
				box-shadow: 0 8px 25px rgba(37, 211, 102, 0.3);
			}
			button:disabled {
				opacity: 0.7; cursor: not-allowed; transform: none;
			}
			.loading { opacity: 0.7; pointer-events: none; }
			.spinner {
				display: none; width: 20px; height: 20px;
				border: 2px solid #ffffff; border-top: 2px solid transparent;
				border-radius: 50%; animation: spin 1s linear infinite;
				margin-right: 10px;
				flex-shrink: 0;
			}
			@keyframes spin {
				0% { transform: rotate(0deg); }
				100% { transform: rotate(360deg); }
			}
			button.loading .spinner { display: block; }
			.description { color: #888; font-size: 12px; margin-top: 6px; }
			.help-link { color: #25D366; text-decoration: none; font-weight: 500; }
			.status {
				padding: 14px 16px; border-radius: 8px; margin-bottom: 20px;
				font-size: 14px; display: none; font-weight: 500;
			}
			.status.success { background: #d4edda; color: #155724; }
			.status.error { background: #f8d7da; color: #721c24; }
		</style>
	</head>
	<body>
		<div class="container">
			<div class="header">
				<div class="logo">📱</div>
				<h2>${t.header.title}</h2>
				<p class="subtitle">${t.header.subtitle}</p>
				<div id="lineInfo" style="font-weight: bold; color: #25D366; display: none;">
					${t.header.lineInfo} <span id="lineNumber">0</span>
				</div>
			</div>
			
			<div id="status" class="status"></div>
			
			<form id="connectorForm">
				<div class="form-group">
					<label for="instance_id">${t.form.instanceId.label}</label>
					<input type="text" id="instance_id" placeholder="${t.form.instanceId.placeholder}" required>
					<div class="description">
						${t.form.instanceId.description} <a href="https://console.green-api.com" target="_blank" class="help-link">${t.form.instanceId.linkText}</a>
					</div>
				</div>
				
				<div class="form-group">
					<label for="api_token">${t.form.apiToken.label}</label>
					<input type="text" id="api_token" placeholder="${t.form.apiToken.placeholder}" required>
					<div class="description">
						${t.form.apiToken.description} <a href="https://console.green-api.com" target="_blank" class="help-link">${t.form.apiToken.linkText}</a>
					</div>
				</div>
				
				<button type="submit" id="saveBtn">
					<span class="spinner"></span>
					${t.form.saveButton}
				</button>
			</form>
		</div>

		<script>
		const placementOptions = ${JSON.stringify(placementOptions)};
		const translations = ${JSON.stringify(t.messages)};
		
		function showStatus(message, type) {
			const status = document.getElementById('status');
			status.textContent = message;
			status.className = 'status ' + type;
			status.style.display = 'block';
		}
		
		function setLoading(loading) {
			const form = document.getElementById('connectorForm');
			const btn = document.getElementById('saveBtn');
			
			if (loading) {
				form.classList.add('loading');
				btn.classList.add('loading');
				btn.disabled = true;
			} else {
				form.classList.remove('loading');
				btn.classList.remove('loading');
				btn.disabled = false;
			}
		}
		
		BX24.init(() => {
			const domain = BX24.getDomain();
			const auth = BX24.getAuth();
			
			if (placementOptions.LINE) {
				document.getElementById('lineNumber').textContent = placementOptions.LINE;
				document.getElementById('lineInfo').style.display = 'block';
			}
			
			if (BX24.resizeWindow) BX24.resizeWindow(600, 600);
			
			document.getElementById('connectorForm').addEventListener('submit', async (e) => {
				e.preventDefault();
				
				const instanceId = document.getElementById('instance_id').value.trim();
				const apiToken = document.getElementById('api_token').value.trim();
				
				if (!instanceId || !apiToken) {
					showStatus(translations.fillAllFields, 'error');
					return;
				}
				
				if (!/^[0-9]{10,12}$/.test(instanceId)) {
					showStatus(translations.invalidInstanceId, 'error');
					return;
				}
				
				if (apiToken.length < 32) {
					showStatus(translations.tokenTooShort, 'error');
					return;
				}
				
				setLoading(true);
				
				try {
					const response = await fetch('/webhooks/bitrix24', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							ACTION: 'SAVE',
							SETTINGS: { instance_id: instanceId, api_token: apiToken },
							LINE: parseInt(placementOptions.LINE) || 0,
							auth: {
								domain: domain,
								access_token: auth.access_token,
								refresh_token: auth.refresh_token || null
							}
						})
					});
					
					const data = await response.json();
					
					if (data.success) {
						showStatus(translations.configSaved, 'success');
						setTimeout(() => BX24.closeApplication && BX24.closeApplication(), 2000);
					} else {
						showStatus(translations.saveFailed + ' ' + (data.message || translations.failed), 'error');
					}
				} catch (error) {
					showStatus(translations.networkError, 'error');
				} finally {
					setLoading(false);
				}
			});
		});
		</script>
	</body>
	</html>`;

		return res.send(html);
	}

}