// Supabase Edge Function: generate-opord
// Ejecuta la generación de OPORD con Gemini exclusivamente en servidor.
// Secretos requeridos en Supabase Dashboard -> Edge Functions -> Secrets:
//   GEMINI_API_KEY
//   SUPABASE_URL
//   SUPABASE_ANON_KEY

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const PROMPT_TEXT = `Eres un oficial de operaciones de Airsoft. Genera una misión breve, directa y con mucho ambiente táctico en ESPAÑOL.
Párrafos cortos. Sin listas.
Responde únicamente con JSON válido: {"title_loc":"...","objective":"...","gear":"...","map_prompt":"..."}.
En map_prompt describe un mapa militar con zonas marcadas como 'SECTOR ALFA', 'ZONA DE EXTRACCIÓN', 'PUNTO BRAVO'.`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'No autorizado' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const geminiKey = Deno.env.get('GEMINI_API_KEY') ?? '';

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData?.user) {
      return new Response(JSON.stringify({ error: 'Sesión inválida' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Validar rol funcional desde base de datos (nunca confiar en el cliente ni en user_metadata)
    const { data: profile, error: profError } = await supabase
      .from('users')
      .select('role, is_admin')
      .eq('id', userData.user.id)
      .single();

    const isAllowed = !profError && profile && (profile.is_admin === true || ['admin', 'jefe_operaciones'].includes(profile.role));
    if (!isAllowed) {
      return new Response(JSON.stringify({ error: 'Permisos insuficientes' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!geminiKey) {
      return new Response(JSON.stringify({
        title_loc: 'OPERACIÓN CENTINELA - Sector Bravo',
        objective: 'Infiltración silenciosa para asegurar inteligencia crítica.',
        gear: 'Uniforme multicam y radio obligatoria.',
        map_prompt: 'Tactical airsoft CQB map',
        is_fallback: true,
        source: 'Reserva local (GEMINI_API_KEY no configurada en servidor)',
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const models = ['gemini-2.0-flash-lite', 'gemini-2.0-flash', 'gemini-2.5-flash'];
    for (const model of models) {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: PROMPT_TEXT }] }] }),
        }
      );

      if (resp.ok) {
        const result = await resp.json();
        const text = result?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
        const match = text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          return new Response(JSON.stringify({
            title_loc: parsed.title_loc || 'OPERACIÓN AGOGE',
            objective: parsed.objective || 'Objetivos tácticos pendientes.',
            gear: parsed.gear || 'Equipación estándar.',
            map_prompt: parsed.map_prompt || 'Tactical airsoft map',
            is_fallback: false,
            source: `Google ${model}`,
          }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }
    }

    return new Response(JSON.stringify({ error: 'No se pudo generar la misión con Gemini' }), {
      status: 502,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('generate-opord error:', err);
    return new Response(JSON.stringify({ error: 'Error interno al generar OPORD' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
