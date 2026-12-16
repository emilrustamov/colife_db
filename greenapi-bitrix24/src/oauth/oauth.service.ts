import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { GreenApiLogger } from "@green-api/greenapi-integration";
import axios from "axios";

export const MESSAGE_SERVICE_SENDER_CODE = "greenapi_wa";

@Injectable()
export class OauthService {
	private readonly logger = GreenApiLogger.getInstance(OauthService.name);

	constructor(
		private readonly configService: ConfigService,
		private readonly prisma: PrismaService,
	) {}

	/**
	 * Saves portal tokens and registers GREEN-API WhatsApp connector + webhooks.
	 */
	async ensurePortalInstall(params: {
		domain: string;
		accessToken: string;
		refreshToken?: string;
		expiresIn?: string | number;
		applicationToken?: string;
	}): Promise<void> {
		const {
			domain,
			accessToken,
			refreshToken = "",
			expiresIn,
			applicationToken = `temp_${Date.now()}`,
		} = params;

		const expiresAt = expiresIn
			? new Date(Date.now() + parseInt(String(expiresIn), 10) * 1000)
			: null;

		await this.prisma.createUser({
			id: domain,
			portalDomain: domain,
			accessToken,
			refreshToken,
			tokenExpiresAt: expiresAt,
			applicationToken,
		});

		this.logger.log(`Bitrix24 app installed for portal: ${domain}`);
		await this.registerMessengerConnector(domain, accessToken);
		await this.registerBitrix24Webhooks(domain, accessToken);
		await this.registerMessageServiceSender(domain, accessToken);
		await this.registerCrmActivityPlacements(domain, accessToken);
	}

	/**
	 * Binds Bitrix events used by the GREEN-API adapter.
	 */
	async registerBitrix24Webhooks(domain: string, accessToken: string): Promise<void> {
		const appUrl = this.configService.get<string>("APP_URL");
		const webhookUrl = `${appUrl}/webhooks/bitrix24`;

		const eventsToRegister = [
			"ONAPPINSTALL",
			"ONAPPUNINSTALL",
			"ONIMCONNECTORMESSAGEADD",
			"ONIMCONNECTORSTATUSDELETE",
			"ONIMCONNECTORLINEDELETE",
		];

		for (const event of eventsToRegister) {
			try {
				await axios.post(`https://${domain}/rest/event.bind?auth=${accessToken}`, {
					event,
					handler: webhookUrl,
					auth_type: 1,
				});
				this.logger.info(`Registered webhook for event: ${event}`, {domain});
			} catch (error: any) {
				this.logger.error(`Failed to register ${event}:`, {
					domain,
					status: error.response?.status,
					data: error.response?.data,
					message: error.message,
				});
			}
		}
	}

	/**
	 * Registers imconnector greenapi_whatsapp in Contact Center.
	 */
	async registerMessengerConnector(domain: string, accessToken: string): Promise<void> {
		const baseUrl = `https://${domain}/rest`;
		const appUrl = this.configService.get<string>("APP_URL");

		const connectorId = "greenapi_whatsapp";
		this.logger.log(`Registering GREEN-API connector for ${domain}`);

		const icon = `<?xml version="1.0" encoding="UTF-8"?>
							<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
							<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="1000px" height="1000px" version="1.1" style="shape-rendering:geometricPrecision; text-rendering:geometricPrecision; image-rendering:optimizeQuality; fill-rule:evenodd; clip-rule:evenodd"
							viewBox="0 0 98.822 98.823"
							 xmlns:xlink="http://www.w3.org/1999/xlink"
							 xmlns:xodm="http://www.corel.com/coreldraw/odm/2003">
							 <defs>
							  <style type="text/css">
							   <![CDATA[
								.fil0 {fill:#3B9702}
								.fil1 {fill:white}
								.fil2 {fill:white;fill-rule:nonzero}
							   ]]>
							  </style>
							 </defs>
							 <g id="Слой_x0020_1">
							  <metadata id="CorelCorpID_0Corel-Layer"/>
							  <g id="_2274748282416">
							   <circle class="fil0" cx="49.411" cy="49.411" r="49.411"/>
							   <path class="fil1" d="M80.075 18.748c-7.846,-7.847 -18.688,-12.701 -30.663,-12.701 -11.976,0 -22.818,4.854 -30.664,12.701 -7.847,7.847 -12.701,18.689 -12.701,30.664 0,11.975 4.854,22.817 12.701,30.664 7.847,7.846 18.689,12.7 30.664,12.7 11.975,0 22.816,-4.853 30.663,-12.7 7.847,-7.847 12.701,-18.689 12.701,-30.664 0,-11.975 -4.854,-22.817 -12.701,-30.664zm-3.425 3.425c-6.971,-6.97 -16.601,-11.282 -27.238,-11.282 -10.638,0 -20.269,4.312 -27.239,11.282 -6.97,6.97 -11.282,16.601 -11.282,27.239 0,10.637 4.312,20.268 11.282,27.238 6.97,6.97 16.601,11.282 27.239,11.282 10.637,0 20.267,-4.311 27.238,-11.282 6.97,-6.97 11.281,-16.601 11.281,-27.238 0,-10.638 -4.311,-20.268 -11.281,-27.239z"/>
							   <path class="fil2" d="M50.839 74.623c-3.9,0 -7.417,-0.627 -10.552,-1.88 -3.134,-1.254 -5.838,-3.018 -8.113,-5.293 -2.275,-2.275 -4.016,-4.945 -5.224,-8.01 -1.207,-3.064 -1.81,-6.407 -1.81,-10.029 0,-3.622 0.65,-6.964 1.95,-10.029 1.3,-3.064 3.122,-5.734 5.466,-8.009 2.346,-2.275 5.131,-4.04 8.358,-5.293 3.227,-1.254 6.768,-1.881 10.622,-1.881 2.646,0 5.165,0.348 7.556,1.045 2.391,0.697 4.573,1.648 6.547,2.855 1.973,1.208 3.61,2.577 4.91,4.11l-7.313 7.661c-1.671,-1.579 -3.47,-2.821 -5.397,-3.726 -1.927,-0.906 -4.098,-1.358 -6.513,-1.358 -1.996,0 -3.842,0.359 -5.536,1.079 -1.695,0.72 -3.181,1.741 -4.457,3.065 -1.277,1.323 -2.264,2.878 -2.961,4.666 -0.696,1.787 -1.044,3.726 -1.044,5.815 0,2.09 0.371,4.017 1.114,5.781 0.743,1.765 1.776,3.308 3.1,4.632 1.322,1.323 2.866,2.356 4.631,3.099 1.764,0.743 3.668,1.114 5.711,1.114 1.439,0 2.774,-0.22 4.005,-0.661 1.23,-0.442 2.321,-1.045 3.273,-1.811 0.952,-0.767 1.695,-1.672 2.229,-2.717 0.533,-1.045 0.801,-2.17 0.801,-3.377l0 -1.811 1.532 2.367 -13.303 0 0 -9.402 22.914 0c0.093,0.511 0.163,1.207 0.209,2.09 0.046,0.882 0.081,1.729 0.104,2.542 0.024,0.813 0.035,1.451 0.035,1.915 0,3.157 -0.568,6.047 -1.706,8.671 -1.137,2.624 -2.739,4.887 -4.806,6.791 -2.066,1.903 -4.492,3.378 -7.278,4.422 -2.785,1.045 -5.804,1.567 -9.054,1.567l0 0z"/>
							  </g>
							 </g>
							</svg>
							`;

		const registerResponse = await axios.post(
			`${baseUrl}/imconnector.register?auth=${accessToken}`,
			{
				ID: connectorId,
				NAME: "GREEN-API WhatsApp",
				PLACEMENT_HANDLER: `${appUrl}/oauth/install`,
				ICON: {
					DATA_IMAGE: "data:image/svg+xml;charset=US-ASCII," + encodeURIComponent(icon),
				},
			},
		);
		if (registerResponse.data.error) {
			throw new Error(`Failed to register connector: ${registerResponse.data.error_description}`);
		}
		this.logger.log(`Connector registered successfully for ${domain}`);
	}

	/**
	 * Registers CRM SMS/WhatsApp provider so operators can write first from a contact card.
	 */
	async registerMessageServiceSender(domain: string, accessToken: string): Promise<void> {
		const baseUrl = `https://${domain}/rest`;
		const appUrl = this.configService.get<string>("APP_URL");
		const handler = `${appUrl}/webhooks/messageservice`;

		try {
			const listResponse = await axios.post(`${baseUrl}/messageservice.sender.list?auth=${accessToken}`, {});
			if (listResponse.data.error) {
				this.logger.error(`messageservice.sender.list failed: ${listResponse.data.error_description || listResponse.data.error}`);
				return;
			}

			const codes: string[] = Array.isArray(listResponse.data.result) ? listResponse.data.result : [];
			if (codes.includes(MESSAGE_SERVICE_SENDER_CODE)) {
				this.logger.log(`Message service sender ${MESSAGE_SERVICE_SENDER_CODE} already registered for ${domain}`);
				return;
			}

			const addResponse = await axios.post(`${baseUrl}/messageservice.sender.add?auth=${accessToken}`, {
				CODE: MESSAGE_SERVICE_SENDER_CODE,
				TYPE: "SMS",
				HANDLER: handler,
				NAME: {
					ru: "GREEN-API WhatsApp",
					en: "GREEN-API WhatsApp",
				},
				DESCRIPTION: {
					ru: "Исходящие WhatsApp через GREEN-API",
					en: "Outbound WhatsApp via GREEN-API",
				},
			});

			if (addResponse.data.error) {
				this.logger.error(`messageservice.sender.add failed: ${addResponse.data.error_description || addResponse.data.error}`);
				return;
			}

			this.logger.log(`Message service sender ${MESSAGE_SERVICE_SENDER_CODE} registered for ${domain}`);
		} catch (error: any) {
			this.logger.error(`Failed to register message service sender: ${error.message}`, {
				domain,
				status: error.response?.status,
				data: error.response?.data,
			});
		}
	}

	/**
	 * Adds GREEN-API button above CRM timeline and tab next to Wazzup/ChatApp.
	 */
	async registerCrmActivityPlacements(domain: string, accessToken: string): Promise<void> {
		const baseUrl = `https://${domain}/rest`;
		const appUrl = this.configService.get<string>("APP_URL");
		const handler = `${appUrl}/crm/whatsapp`;
		const placements = [
			"CRM_DEAL_DETAIL_ACTIVITY",
			"CRM_CONTACT_DETAIL_ACTIVITY",
			"CRM_LEAD_DETAIL_ACTIVITY",
			"CRM_COMPANY_DETAIL_ACTIVITY",
			"CRM_DEAL_DETAIL_TAB",
			"CRM_CONTACT_DETAIL_TAB",
			"CRM_LEAD_DETAIL_TAB",
			"CRM_COMPANY_DETAIL_TAB",
		];

		for (const placement of placements) {
			try {
				const response = await axios.post(`${baseUrl}/placement.bind?auth=${accessToken}`, {
					PLACEMENT: placement,
					HANDLER: handler,
					TITLE: "GREEN-API WhatsApp",
					LANG_ALL: {
						ru: {TITLE: "GREEN-API WhatsApp"},
						en: {TITLE: "GREEN-API WhatsApp"},
					},
				});
				if (response.data.error) {
					const description = response.data.error_description || response.data.error;
					if (String(description).includes("already binded")) {
						this.logger.log(`CRM placement already bound: ${placement}`);
						continue;
					}
					this.logger.error(`placement.bind ${placement} failed: ${description}`);
					continue;
				}
				this.logger.log(`CRM placement bound: ${placement}`);
			} catch (error: any) {
				const description = error.response?.data?.error_description || error.message;
				if (String(description).includes("already binded")) {
					this.logger.log(`CRM placement already bound: ${placement}`);
					continue;
				}
				this.logger.error(`Failed to bind CRM placement ${placement}: ${error.message}`, {
					domain,
					status: error.response?.status,
					data: error.response?.data,
				});
			}
		}
	}
}
