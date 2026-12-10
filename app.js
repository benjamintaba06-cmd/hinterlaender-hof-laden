(() => {
  const config = window.HOF_CONFIG || {};
  const supabaseReady = Boolean(window.supabase && config.supabaseUrl && config.supabasePublishableKey && !config.supabaseUrl.includes("YOUR_") && !config.supabasePublishableKey.includes("YOUR_"));
  const client = supabaseReady ? window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey) : null;
  const grid = document.getElementById("product-grid");
  const count = document.getElementById("cart-count");
  const dialog = document.getElementById("cart-dialog");
  const checkoutForm = document.getElementById("checkout-form");
  const status = document.getElementById("checkout-status");
  let products = [], cart = [];
  const money = value => new Intl.NumberFormat("de-DE",{style:"currency",currency:"EUR"}).format(value);
  const safe = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const isDigitalAccess = p => p.slug === "pedigree-of-pigeons-zugang" || p.name === "Pedigree of Pigeons – Einmalzugang";
  const cartIsDigital = () => cart.length > 0 && cart.every(x => x.digital);
  const cartIsGoods = () => cart.length > 0 && cart.every(x => !x.digital);
  function render(list=products) {
    if (!list.length) {
      grid.innerHTML='<div class="empty-state"><span>✳</span><h3>Unser Laden füllt sich gerade.</h3><p>Die ersten Produkte findest du bald hier.</p></div>';
      return;
    }
    grid.innerHTML=list.map(p=>{
      const digital=isDigitalAccess(p);
      const inStock=digital || (Number.isInteger(p.stock_quantity) && p.stock_quantity>0);
      const price=money(Number(p.price))+(p.name==="Ziegenfleisch"?" / kg":"");
      return `<article class="product-card"><div class="product-image${p.image_url ? " has-image" : ""}">${p.image_url ? `<img src="${safe(p.image_url)}" alt="${safe(p.name)}" loading="lazy">` : "✳"}</div><p class="eyebrow">${safe(p.category || "HOFPRODUKT")}</p><h3>${safe(p.name)}</h3><p>${safe(p.description || "")}</p><div class="product-meta"><strong>${price}</strong><button data-add="${safe(p.id)}" ${inStock?"":"disabled"}>${inStock?"In den Warenkorb":"Derzeit nicht auf Lager"}</button></div></article>`;
    }).join("");
  }
  function renderCart() {
    count.textContent=cart.reduce((n,x)=>n+x.qty,0);
    document.getElementById("cart-items").innerHTML=cart.length?cart.map(x=>`<div class="cart-item-row"><span class="cart-item-name">${safe(x.name)}</span><span class="cart-qty">${x.qty} ${x.name==="Ziegenfleisch"?"kg":"×"}</span><span class="cart-line-price">${money(x.price)}</span><strong>= ${money(x.price*x.qty)}</strong><button type="button" class="cart-remove" data-remove="${safe(x.id)}" aria-label="${safe(x.name)} aus dem Warenkorb entfernen" title="Produkt entfernen">Entfernen</button></div>`).join(""):'<p>Dein Warenkorb ist noch leer.</p>';
    document.getElementById("cart-total").textContent=money(cart.reduce((n,x)=>n+x.price*x.qty,0));
    const actions=document.getElementById("cart-actions");
    actions.hidden=!cart.length;
    checkoutForm.hidden=true;
     document.getElementById("digital-checkout-fields").hidden=true;
    document.getElementById("goods-checkout-fields").hidden=true;
    status.textContent="";
    const mixed=cart.some(x=>x.digital)&&!cartIsDigital();
    document.getElementById("go-checkout").disabled=mixed;
    if(mixed) status.textContent="Den digitalen Einmalzugang und Hofladenprodukte bitte getrennt bestellen.";
  }
  document.getElementById("cart-items").addEventListener("click",e=>{
    const button=e.target.closest("[data-remove]");
    if(!button)return;
    const id=button.dataset.remove;
    cart=cart.filter(item=>String(item.id)!==String(id));
    renderCart();
  });
  grid.addEventListener("click",e=>{
    const id=e.target.closest("[data-add]")?.dataset.add;
    if(!id)return;
    const p=products.find(x=>String(x.id)===id);
    if(!p)return;
    if(!isDigitalAccess(p)&&(!Number.isInteger(p.stock_quantity)||p.stock_quantity<1))return;
    if(cart.length && cart.some(x=>x.digital!==isDigitalAccess(p))){
      alert("Den digitalen Einmalzugang und Hofladenprodukte bitte getrennt bestellen. Schließe zuerst den aktuellen Warenkorb ab oder leere ihn.");
      return;
    }
    const found=cart.find(x=>String(x.id)===id);
    if(found) {
      if(!isDigitalAccess(p)&&p.stock_quantity!==null&&found.qty>=p.stock_quantity)return;
      if(isDigitalAccess(p))return;
      found.qty++;
    } else cart.push({id:p.id,name:p.name,price:Number(p.price),qty:1,digital:isDigitalAccess(p)});
    renderCart();
    if(!dialog.open)dialog.showModal();
  });
  document.getElementById("cart-open").addEventListener("click",()=>dialog.showModal());
  document.getElementById("cart-close").addEventListener("click",()=>dialog.close());
  document.getElementById("continue-shopping").addEventListener("click",()=>dialog.close());
  document.getElementById("go-checkout").addEventListener("click",()=>{
    if(!cart.length)return;
    if(!cartIsDigital()&&!cartIsGoods()){status.textContent="Bitte den digitalen Einmalzugang und Hofladenprodukte getrennt bestellen.";return;}
    const digital=cartIsDigital();
    const digitalFields=document.getElementById("digital-checkout-fields");
    const goodsFields=document.getElementById("goods-checkout-fields");
    // Reset both checkout modes explicitly so a previous subscription form can never remain visible for shop goods.
    checkoutForm.reset();
    checkoutForm.hidden=false;
    checkoutForm.dataset.mode=digital?"digital":"goods";
    digitalFields.hidden=!digital;
    goodsFields.hidden=digital;
    digitalFields.inert=!digital;
    goodsFields.inert=digital;
    digitalFields.setAttribute("aria-hidden",String(!digital));
    goodsFields.setAttribute("aria-hidden",String(digital));
    digitalFields.style.setProperty("display",digital?"grid":"none","important");
    goodsFields.style.setProperty("display",digital?"none":"grid","important");
    digitalFields.querySelectorAll("input").forEach(el=>el.required=digital);
    goodsFields.querySelectorAll("input").forEach(el=>el.required=!digital);
    status.textContent="";
    checkoutForm.scrollIntoView({behavior:"smooth",block:"nearest"});
  });
  checkoutForm.addEventListener("submit",async e=>{
    e.preventDefault();
    if(!client){status.textContent="Der Shop ist momentan nicht erreichbar. Bitte später erneut versuchen.";return;}
    if(!checkoutForm.reportValidity())return;
    const button=checkoutForm.querySelector(cartIsDigital() ? "#digital-checkout-fields button[type=submit]" : "#goods-checkout-fields button[type=submit]");
    button.disabled=true;
    try{
      if(cartIsDigital()){
        const fd=new FormData(checkoutForm);
        if(cart.length!==1||cart[0].qty!==1)throw new Error("Der digitale Zugang kann nur einmal pro Bestellung gekauft werden.");
        status.textContent="Einmalige Zahlung über SumUp wird vorbereitet …";
        const {data,error}=await client.functions.invoke("create-hof-order-checkout",{body:{
          name:String(fd.get("digitalName")||""),email:String(fd.get("digitalEmail")||""),
          items:cart.map(x=>({id:x.id,quantity:x.qty}))
        }});
        if(error||!data?.url)throw new Error(data?.error||error?.message||"Die Zahlung konnte nicht gestartet werden.");
        status.textContent=`Bestellung #${data.orderNumber}: Einmaliger Zugang · Gesamt ${money(data.total)}. Weiterleitung zu SumUp …`;
        window.location.assign(data.url);
      }else if(cartIsGoods()){
        const fd=new FormData(checkoutForm);
        status.textContent="Fahrstrecke und Liefergebühr werden berechnet …";
        const {data,error}=await client.functions.invoke("create-hof-order-checkout",{body:{
          name:String(fd.get("goodsName")||""),email:String(fd.get("goodsEmail")||""),
          street:String(fd.get("street")||""),postalCode:String(fd.get("postalCode")||""),city:String(fd.get("city")||""),
          items:cart.map(x=>({id:x.id,quantity:x.qty}))
        }});
        if(error||!data?.url)throw new Error(data?.error||error?.message||"Die Bestellung konnte nicht vorbereitet werden.");
        status.textContent=`Bestellung #${data.orderNumber}: ${data.distanceKm.toLocaleString("de-DE")} km Fahrstrecke · Lieferung ${money(data.shipping)} · Gesamt ${money(data.total)}. Weiterleitung zu SumUp …`;
        window.location.assign(data.url);
      }else throw new Error("Bitte prüfe deinen Warenkorb.");
    }catch(err){status.textContent=err.message||"Checkout fehlgeschlagen.";button.disabled=false;}
  });
  document.getElementById("categories").addEventListener("click",e=>{
    const b=e.target.closest("[data-category]");if(!b)return;
    document.querySelectorAll(".category").forEach(x=>x.classList.toggle("active",x===b));
    render(b.dataset.category==="Alle"?products:products.filter(p=>p.category===b.dataset.category));
  });
  async function loadProducts(){
    if(!client)return;
    try{
      const {data,error}=await client.from("products").select("id,name,description,price,category,image_url,stock_quantity").eq("active",true).order("sort_order").order("created_at",{ascending:false});
      if(error)throw error;
      products=data||[];render();
    }catch(err){console.error("Produktkatalog konnte nicht geladen werden:",err.message);}
  }
  async function verifyReturnedPayment(){
    const params=new URLSearchParams(location.search);
    if(params.get("order_payment")!=="return"||!params.get("order_id")||!client)return;
    const orderId=params.get("order_id");
    history.replaceState({},document.title,location.pathname+location.hash);
    const notice=document.createElement("div");
    notice.className="payment-return-notice";
    notice.setAttribute("role","status");
    notice.textContent="Zahlung wird geprüft …";
    document.querySelector("main").prepend(notice);
    const {data,error}=await client.functions.invoke("verify-hof-order-payment",{body:{order_id:orderId}});
    if(error||data?.error){
      notice.textContent=data?.error||"Der Zahlungsstatus konnte gerade nicht geprüft werden. Bitte kontaktiere uns mit deiner Bestellnummer.";
      return;
    }
    if(data?.failed){notice.textContent=`Bestellung #${data.orderNumber}: Die Zahlung wurde nicht abgeschlossen. Du kannst es erneut versuchen.`;return;}
    if(data?.paid){
      notice.textContent=`Vielen Dank! Deine Bestellung #${data.orderNumber} wurde bezahlt und an den Hof übermittelt.`;
      cart=[];renderCart();await loadProducts();
    }else{
      notice.textContent=`Bestellung #${data.orderNumber}: Die Zahlung ist noch nicht bestätigt. Bitte warte kurz und lade die Seite erneut, falls du bereits bezahlt hast.`;
    }
  }
  if(client){loadProducts().then(verifyReturnedPayment);}
  window.HofShop={supabaseReady,refresh:loadProducts};
})();