import TelegramBot from 'node-telegram-bot-api'
import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'

dotenv.config()

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY)
const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true })

// Sesiones en memoria
const session = {}

// Menú principal (/start)
const mainMenu = {
    reply_markup: {
        inline_keyboard: [
            [{ text: "📜 Ver Menú", callback_data: "ver_menu" }],
            [{ text: "🧾 Ver Pedidos", callback_data: "ver_pedidos" }],
            [{ text: "❓ Ayuda", callback_data: "ayuda" }]
        ]
    }
}

function clearSession(chatId) {
    delete session[chatId]
}

// ✅ Teclado auxiliar mejorado
// Permite ocultar los botones "Volver al menú principal" según el contexto
function helpButtonKeyboard(extraRows = [], options = { showBack: true }) {
    const buttons = [...extraRows]

    if (options.showBack) {
        buttons.push([{ text: "🔙 Volver al menú principal", callback_data: "volver_inicio" }])
    }

    buttons.push([{ text: "❓ Ayuda", callback_data: "ayuda" }])

    return { reply_markup: { inline_keyboard: buttons } }
}

// /start → Menú principal
bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id
    clearSession(chatId)
    bot.sendMessage(
        chatId,
        `👋 ¡Hola ${msg.from.first_name || 'usuario'}!\nBienvenido. Usa el menú para ver los productos o tus pedidos.`,
        mainMenu
    )
})

// CALLBACKS
bot.on('callback_query', async (query) => {
    const chatId = query.message.chat.id
    const action = query.data

    if (!session[chatId]) session[chatId] = { step: 'idle', cart: [] }

    // Volver al menú principal
    if (action === 'volver_inicio') {
        clearSession(chatId)
        await bot.sendMessage(chatId, `👋 ¡Hola ${query.from.first_name || 'usuario'}!\nMenú principal:`, mainMenu)
        bot.answerCallbackQuery(query.id)
        return
    }

    // Ver detalle de producto
    if (action && action.startsWith('product:')) {
        const prodId = action.split(':')[1]
        const { data: producto, error } = await supabase
            .from('productos')
            .select('id, nombre, descripcion, precio, stock, activo')
            .eq('id', prodId)
            .single()

        if (error || !producto) {
            await bot.sendMessage(chatId, '❌ Error al obtener el producto.', helpButtonKeyboard())
            bot.answerCallbackQuery(query.id)
            return
        }

        const disponible = producto.activo && producto.stock > 0
        const disponibilidadTexto = disponible ? 'Disponible' : 'Agotado'

        session[chatId].product = {
            id: producto.id,
            nombre: producto.nombre,
            precio: parseFloat(producto.precio),
            stock: producto.stock
        }

        const detalle = `🍽️ *${producto.nombre}*\n\n${producto.descripcion || ''}\n\n💰 *Precio:* $${producto.precio}\n🟢 *Estado:* ${disponibilidadTexto}`

        const buttons = []
        if (disponible) buttons.push([{ text: "➕ Realizar pedido", callback_data: `order:${producto.id}` }])
        else buttons.push([{ text: "⚠️ Agotado", callback_data: "ver_menu" }])

        await bot.sendMessage(chatId, detalle, { parse_mode: 'Markdown', ...helpButtonKeyboard(buttons) })
        bot.answerCallbackQuery(query.id)
        return
    }

    // Iniciar flujo de pedido
    if (action && action.startsWith('order:')) {
        const prodId = action.split(':')[1]
        let prod = session[chatId]?.product

        if (!prod || prod.id !== prodId) {
            const { data } = await supabase
                .from('productos')
                .select('id, nombre, precio, stock')
                .eq('id', prodId)
                .single()

            if (!data) {
                await bot.sendMessage(chatId, '❌ No se encontró el producto.', helpButtonKeyboard())
                bot.answerCallbackQuery(query.id)
                return
            }

            prod = data
            session[chatId].product = {
                id: prod.id,
                nombre: prod.nombre,
                precio: parseFloat(prod.precio),
                stock: prod.stock
            }
        }

        if (prod.stock <= 0) {
            await bot.sendMessage(chatId, `❌ "${prod.nombre}" está agotado.`, helpButtonKeyboard())
            bot.answerCallbackQuery(query.id)
            return
        }

        session[chatId].step = 'await_quantity'

        // ✅ Aquí solo mostramos "Cancelar" y "Ayuda"
        await bot.sendMessage(chatId,
            `Has seleccionado *${prod.nombre}*.\nIngresa la *cantidad* que deseas (número entero):`,
            {
                parse_mode: 'Markdown',
                ...helpButtonKeyboard(
                    [[{ text: "❌ Cancelar", callback_data: "cancelar_pedido" }]],
                    { showBack: false }
                )
            }
        )

        bot.answerCallbackQuery(query.id)
        return
    }

    // Cancelar pedido
    if (action === 'cancelar_pedido') {
        clearSession(chatId)
        await bot.sendMessage(chatId, '❌ Pedido cancelado. Volviendo al inicio.', mainMenu)
        bot.answerCallbackQuery(query.id)
        return
    }

    // Ver menú (productos)
    if (action === 'ver_menu') {
        const { data: productos, error } = await supabase
            .from('productos')
            .select('id, nombre, stock, activo')
            .eq('activo', true)
            .order('nombre', { ascending: true })

        if (error || !productos || productos.length === 0) {
            await bot.sendMessage(chatId, '😔 No hay productos disponibles actualmente.', helpButtonKeyboard())
            bot.answerCallbackQuery(query.id)
            return
        }

        const keyboardRows = productos.map(p => [
            { text: `${p.nombre}${p.stock > 0 ? '' : ' (Agotado)'}`, callback_data: `product:${p.id}` }
        ])

        await bot.sendMessage(chatId, "📋 *Selecciona un producto:*", {
            parse_mode: 'Markdown',
            ...helpButtonKeyboard(keyboardRows)
        })

        bot.answerCallbackQuery(query.id)
        return
    }

    // Ver carrito
    if (action === 'ver_carrito') {
        const cart = session[chatId]?.cart || []
        if (cart.length === 0) {
            await bot.sendMessage(chatId, '🛒 Tu carrito está vacío.', helpButtonKeyboard([
                [{ text: "📜 Ver Menú", callback_data: "ver_menu" }]
            ]))
            bot.answerCallbackQuery(query.id)
            return
        }

        let total = 0
        const list = cart.map(item => {
            total += item.subtotal
            return `• *${item.nombre}* x${item.cantidad} — $${item.subtotal.toFixed(2)}`
        }).join('\n')

        const resumen = `🛍️ *Tu carrito:*\n\n${list}\n\n💰 *Total:* $${total.toFixed(2)}`
        await bot.sendMessage(chatId, resumen, {
            parse_mode: 'Markdown',
            ...helpButtonKeyboard([
                [{ text: "➕ Seguir comprando", callback_data: "ver_menu" }],
                [{ text: "🧾 Finalizar pedido", callback_data: "finalizar_pedido" }]
            ])
        })

        bot.answerCallbackQuery(query.id)
        return
    }

    // Finalizar pedido
    if (action === 'finalizar_pedido') {
        const cart = session[chatId]?.cart || []
        if (cart.length === 0) {
            await bot.sendMessage(chatId, '🛒 Tu carrito está vacío.', helpButtonKeyboard())
            bot.answerCallbackQuery(query.id)
            return
        }

        try {
            // Buscar o crear cliente
            let { data: cliente } = await supabase
                .from('clientes')
                .select('id')
                .eq('telefono', String(chatId))
                .single()

            if (!cliente) {
                const { data: nuevoCliente } = await supabase
                    .from('clientes')
                    .insert([{
                        telefono: String(chatId),
                        nombre: query.from.first_name || 'Cliente Telegram',
                        created_at: new Date().toISOString()
                    }])
                    .select('id')
                    .single()

                cliente = nuevoCliente
            }

            const total = cart.reduce((acc, item) => acc + item.subtotal, 0)

            const { data: pedido } = await supabase
                .from('pedidos')
                .insert([{
                    cliente_id: cliente.id,
                    monto_total: total,
                    estado: 'pendiente',
                    fecha_pedido: new Date().toISOString()
                }])
                .select('id')
                .single()

            const detalles = cart.map(item => ({
                pedido_id: pedido.id,
                producto_id: item.id,
                cantidad: item.cantidad,
                precio_unitario: item.precio,
                subtotal: item.subtotal
            }))

            await supabase.from('detalle_pedidos').insert(detalles)

            clearSession(chatId)

            const fecha = new Date().toLocaleString()
            await bot.sendMessage(chatId,
                `✅ *Pedido confirmado*\n\n📅 Fecha: ${fecha}\n💰 Total: $${total.toFixed(2)}\n📦 Estado: *PENDIENTE*\n\nTu pedido está en proceso. 🚚✨`,
                { parse_mode: 'Markdown', ...mainMenu }
            )

        } catch (err) {
            console.error('❌ Error al finalizar pedido:', err)
            await bot.sendMessage(chatId, '❌ Error al procesar tu pedido.', helpButtonKeyboard())
        }

        bot.answerCallbackQuery(query.id)
        return
    }

    // Ver pedidos (cliente)
    if (action === 'ver_pedidos') {
        try {
            const { data: cliente } = await supabase
                .from('clientes')
                .select('id')
                .eq('telefono', String(chatId))
                .single()

            if (!cliente) {
                await bot.sendMessage(chatId, '📭 No tienes pedidos registrados aún.', helpButtonKeyboard())
                bot.answerCallbackQuery(query.id)
                return
            }

            const { data: pedidos } = await supabase
                .from('pedidos')
                .select('estado, monto_total, fecha_pedido')
                .eq('cliente_id', cliente.id)
                .order('fecha_pedido', { ascending: false })

            if (!pedidos || pedidos.length === 0) {
                await bot.sendMessage(chatId, '🧾 No tienes pedidos registrados.', helpButtonKeyboard())
                bot.answerCallbackQuery(query.id)
                return
            }

            const list = pedidos.map((p, i) => {
                const fecha = new Date(p.fecha_pedido).toLocaleString('es-CO', {
                    dateStyle: 'medium',
                    timeStyle: 'short'
                })
                return `🧾 *Pedido ${i + 1}*\n📅 *Fecha:* ${fecha}\n💰 *Total:* $${p.monto_total.toFixed(2)}\n📦 *Estado:* ${p.estado.toUpperCase()}`
            }).join('\n\n')

            await bot.sendMessage(chatId, `📋 *Tus pedidos recientes:*\n\n${list}`, {
                parse_mode: 'Markdown',
                ...helpButtonKeyboard()
            })

        } catch (err) {
            console.error('Error al obtener pedidos:', err)
            await bot.sendMessage(chatId, '❌ Error al obtener tus pedidos.', helpButtonKeyboard())
        }

        bot.answerCallbackQuery(query.id)
        return
    }

    // Ayuda
    if (action === 'ayuda') {
        await bot.sendMessage(chatId,
            `ℹ️ *Ayuda rápida*\n\n• /start — Reinicia el bot (menú principal)\n• Ver Menú — Ver productos disponibles\n• Añade productos con "➕ Realizar pedido"\n• Usa "❌ Cancelar" para volver al inicio.`,
            { parse_mode: 'Markdown', ...helpButtonKeyboard() }
        )
        bot.answerCallbackQuery(query.id)
        return
    }

    bot.answerCallbackQuery(query.id)
})

// Manejo de texto (cantidad)
bot.on('message', async (msg) => {
    const chatId = msg.chat.id
    if (!msg.text || msg.text.startsWith('/')) return

    const s = session[chatId]
    if (!s || s.step !== 'await_quantity') return

    const cantidad = parseInt(msg.text.trim(), 10)
    if (isNaN(cantidad) || cantidad <= 0) {
        await bot.sendMessage(chatId, '⚠️ Ingresa un número válido mayor a 0.', helpButtonKeyboard())
        return
    }

    const prod = s.product
    const { data: prodData } = await supabase
        .from('productos')
        .select('stock, nombre, precio')
        .eq('id', prod.id)
        .single()

    if (!prodData || prodData.stock <= 0) {
        await bot.sendMessage(chatId, `❌ ${prod.nombre} está agotado.`, helpButtonKeyboard())
        clearSession(chatId)
        return
    }

    if (cantidad > prodData.stock) {
        await bot.sendMessage(chatId, `⚠️ Solo hay ${prodData.stock} unidades disponibles.`, helpButtonKeyboard())
        return
    }

    if (!s.cart) s.cart = []
    const subtotal = parseFloat((prodData.precio * cantidad).toFixed(2))
    const existing = s.cart.find(it => it.id === prod.id)

    if (existing) {
        existing.cantidad += cantidad
        existing.subtotal = parseFloat((existing.cantidad * prodData.precio).toFixed(2))
    } else {
        s.cart.push({ id: prod.id, nombre: prodData.nombre, precio: parseFloat(prodData.precio), cantidad, subtotal })
    }

    s.step = 'idle'

    await bot.sendMessage(chatId,
        `✅ Añadido al carrito: *${prodData.nombre}* x${cantidad} — $${subtotal.toFixed(2)}`,
        {
            parse_mode: 'Markdown',
            ...helpButtonKeyboard([
                [{ text: '🛒 Ver carrito', callback_data: 'ver_carrito' }],
                [{ text: '➕ Seguir comprando', callback_data: 'ver_menu' }],
                [{ text: '❌ Cancelar pedido', callback_data: 'cancelar_pedido' }]
            ])
        }
    )
})

console.log('🤖 Bot de Telegram ejecutándose correctamente...')
