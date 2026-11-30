const { NodeSSH } = require('node-ssh');
const path = require('path');
const fs = require('fs');
const ssh = new NodeSSH();

async function normalizeExistingBroadlinkCommands() {
  try {
    let envFile = fs.readFileSync(path.join(__dirname, '..', 'next-app', '.env.local'), 'utf8').replace(/^\uFEFF/, '');
    let SUPABASE_URL = '';
    let SUPABASE_ANON_KEY = '';
    envFile.split('\n').forEach(l => {
      if (l.includes('NEXT_PUBLIC_SUPABASE_URL=')) SUPABASE_URL = l.split('=')[1].trim();
      if (l.includes('NEXT_PUBLIC_SUPABASE_ANON_KEY=')) SUPABASE_ANON_KEY = l.split('=')[1].trim();
    });
    const headers = {
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    };
    const res = await fetch(`${SUPABASE_URL}/rest/v1/broadlink_commands?select=*&order=created_at.asc`, { headers });
    const cmds = await res.json();
    let idx = 1;
    for (const cmd of cmds) {
      if (cmd.hex_code && (cmd.hex_code.startsWith('MACRO:') || cmd.hex_code.startsWith('TUYA:'))) continue;
      if (!cmd.device_ip || !cmd.device_ip.trim().startsWith('{')) {
        const meta = JSON.stringify({
          equipment: 'Climatizador',
          order: idx++,
          ip: cmd.device_ip || '192.168.100.7',
        });
        await fetch(`${SUPABASE_URL}/rest/v1/broadlink_commands?id=eq.${cmd.id}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ device_ip: meta }),
        });
        console.log(`Normalizado comando "${cmd.name}" -> ${meta}`);
      }
    }
  } catch (e) {
    console.warn("Aviso normalizando comandos:", e.message);
  }
}

async function syncTuyaEnvToRemote() {
  const envPath = path.join(__dirname, '..', 'next-app', '.env.local');
  const envFile = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  const tuyaKeys = ['TUYA_API_ENDPOINT', 'TUYA_ACCESS_ID', 'TUYA_ACCESS_SECRET', 'TUYA_AC_DEVICE_ID'];
  const tuyaVars = {};

  envFile.split('\n').forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    for (const key of tuyaKeys) {
      if (trimmed.startsWith(`${key}=`)) {
        tuyaVars[key] = trimmed.split(`${key}=`)[1].trim();
      }
    }
  });

  if (Object.keys(tuyaVars).length === 0) {
    console.warn("⚠️ No se encontraron variables TUYA_* en next-app/.env.local; se omite sincronización env.");
    return;
  }

  const b64 = Buffer.from(JSON.stringify(tuyaVars), 'utf8').toString('base64');
  const remoteScript = `
    const fs = require('fs');
    const vars = JSON.parse(Buffer.from('${b64}', 'base64').toString('utf8'));
    for (const filePath of ['/opt/crm-cannabis-next/.env.local', '/opt/crm-cannabis-next/next-app/.env.local']) {
      let content = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
      const lines = content ? content.replace(/\\r\\n/g, '\\n').split('\\n') : [];
      for (const [k, v] of Object.entries(vars)) {
        const idx = lines.findIndex(l => l.trim().startsWith(k + '='));
        if (idx >= 0) lines[idx] = k + '=' + v;
        else lines.push(k + '=' + v);
      }
      fs.writeFileSync(filePath, lines.filter((l, i, arr) => !(i === arr.length - 1 && l === '')).join('\\n') + '\\n', 'utf8');
    }
    console.log('Synced TUYA env keys:', Object.keys(vars).join(', '));
  `.trim().replace(/\n\s*/g, ' ');

  const res = await ssh.execCommand(`node -e "${remoteScript.replace(/"/g, '\\"')}"`);
  console.log("Env Tuya VPS:", res.stdout || res.stderr);
  if (res.code !== 0) {
    throw new Error(`Error sincronizando variables TUYA_* en VPS: ${res.stderr}`);
  }
}

async function run() {
  try {
    await normalizeExistingBroadlinkCommands();

    console.log("1. Conectando al VPS de Contabo (109.199.99.126)...");
    await ssh.connect({ host: '109.199.99.126', username: 'root', password: 'FVRu0i2XiWUP93OtQfI7LvPKod' });

    console.log("1b. Sincronizando credenciales Tuya en .env.local del VPS...");
    await syncTuyaEnvToRemote();

    console.log("2. Subiendo mqtt_logger.js...");
    const localMqttLogger = path.join(__dirname, 'mqtt_logger.js');
    await ssh.putFile(localMqttLogger, '/opt/crm-cannabis-next/scripts_mantenimiento/mqtt_logger.js');
    await ssh.putFile(localMqttLogger, '/opt/crm-cannabis-next/mqtt_logger.js');

    console.log("3. Reiniciando mqtt_logger...");
    await ssh.execCommand('pm2 restart mqtt_logger');

    console.log("4. Subiendo APIs y componentes de Climatización / Broadlink / Tuya AC...");
    const nextAppRoot = path.join(__dirname, '..', 'next-app');
    const targetRoot = '/opt/crm-cannabis-next/next-app';

    await ssh.execCommand(
      `mkdir -p ${targetRoot}/src/lib/iot ${targetRoot}/src/app/api/iot/tuya-ac ${targetRoot}/src/app/api/iot/climate-automation ${targetRoot}/src/app/iot/devices ${targetRoot}/src/components/dashboard`
    );

    await ssh.putFile(
      path.join(nextAppRoot, 'src/lib/iot/tuyaClient.ts'),
      `${targetRoot}/src/lib/iot/tuyaClient.ts`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/lib/iot/autopilotControl.ts'),
      `${targetRoot}/src/lib/iot/autopilotControl.ts`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/app/api/iot/tuya-ac/route.ts'),
      `${targetRoot}/src/app/api/iot/tuya-ac/route.ts`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/app/api/iot/climate-automation/route.ts'),
      `${targetRoot}/src/app/api/iot/climate-automation/route.ts`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/app/iot/devices/TuyaAcPanel.tsx'),
      `${targetRoot}/src/app/iot/devices/TuyaAcPanel.tsx`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/app/iot/devices/page.tsx'),
      `${targetRoot}/src/app/iot/devices/page.tsx`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/app/iot/devices/BroadlinkPanel.tsx'),
      `${targetRoot}/src/app/iot/devices/BroadlinkPanel.tsx`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/app/iot/devices/ClimateAutomationPanel.tsx'),
      `${targetRoot}/src/app/iot/devices/ClimateAutomationPanel.tsx`
    );
    await ssh.putFile(
      path.join(nextAppRoot, 'src/components/dashboard/DashboardControls.tsx'),
      `${targetRoot}/src/components/dashboard/DashboardControls.tsx`
    );

    console.log("5. Compilando Next.js en VPS Contabo...");
    const buildRes = await ssh.execCommand('npm run build', { cwd: targetRoot });
    console.log(buildRes.stdout.slice(-1500));
    if (buildRes.stderr) console.error("BUILD STDERR:", buildRes.stderr);
    if (buildRes.code !== 0) {
      throw new Error(`Next.js build failed with exit code ${buildRes.code}`);
    }

    console.log("6. Reiniciando next-hud en PM2...");
    await ssh.execCommand('pm2 restart next-hud');

    console.log("7. Verificando endpoints /api/iot/climate-automation y /api/iot/tuya-ac...");
    await new Promise(r => setTimeout(r, 3000));
    const verifyRes = await ssh.execCommand('curl -s http://127.0.0.1/api/iot/climate-automation');
    console.log("Respuesta GET /api/iot/climate-automation (ok):", verifyRes.stdout.slice(0, 220));

    const tuyaGetRes = await ssh.execCommand('curl -s http://127.0.0.1/api/iot/tuya-ac');
    console.log("Respuesta GET /api/iot/tuya-ac:", tuyaGetRes.stdout);

    const tuyaSeedRes = await ssh.execCommand(
      'curl -s -X POST -H "Content-Type: application/json" -d \'{"action":"seed_presets"}\' http://127.0.0.1/api/iot/tuya-ac'
    );
    console.log("Respuesta POST seed_presets /api/iot/tuya-ac:", tuyaSeedRes.stdout.slice(0, 400));

    console.log("8. Verificando logs recientes de mqtt_logger...");
    const logsRes = await ssh.execCommand('pm2 logs mqtt_logger --lines 20 --nostream');
    console.log(logsRes.stdout);

    console.log("✅ ¡Despliegue del motor Climático + Aire Portátil Tuya Wi-Fi completado con éxito!");
    process.exit(0);
  } catch (e) {
    console.error("❌ Error durante despliegue:", e);
    process.exit(1);
  }
}

run();
