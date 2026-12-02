import { EcommerceWorkspaceView } from '@/components/ecommerce/EcommerceWorkspaceView';
import { useEcommerceWorkspace } from '@/hooks/useEcommerceWorkspace';
export default function EcommerceOrdersPage() {
 const data=useEcommerceWorkspace('orders');
 return <EcommerceWorkspaceView kind="orders" data={data}/>;
}
